import { and, asc, eq } from "drizzle-orm";
import { schema, type MeshDb } from "@agent-mesh/db";

/**
 * Every verified user gets one private organization ("personal workspace") they own.
 * Ids and slug are derived from the user id (never the email), so creating it is idempotent.
 */
export function personalWorkspaceIds(userId: string) {
  return {
    organizationId: `org_personal_${userId}`,
    memberId: `mem_personal_${userId}`,
    slug: `personal-${userId}`,
  };
}

/**
 * Creates the user's personal workspace with an owner membership. The membership is only
 * inserted together with a newly created org, so a membership that was removed later is never
 * re-granted. Returns the org id when it was created now, otherwise null.
 */
export async function ensurePersonalWorkspace(db: MeshDb, userId: string): Promise<string | null> {
  const ids = personalWorkspaceIds(userId);
  return db.transaction(async (tx) => {
    const created = await tx
      .insert(schema.organization)
      .values({ id: ids.organizationId, name: "Personal workspace", slug: ids.slug })
      .onConflictDoNothing()
      .returning({ id: schema.organization.id });
    if (created.length === 0) return null;
    await tx
      .insert(schema.member)
      .values({ id: ids.memberId, organizationId: ids.organizationId, userId, role: "owner" })
      .onConflictDoNothing();
    return ids.organizationId;
  });
}

async function findEarliestMembership(db: MeshDb, userId: string): Promise<string | null> {
  const [earliest] = await db
    .select({ organizationId: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt), asc(schema.member.id))
    .limit(1);
  return earliest?.organizationId ?? null;
}

/**
 * The organization a new session should start in: the user's earliest membership, else a fresh
 * personal workspace. Null when the user has no membership and their workspace already exists
 * (for example their membership was removed); the session then has no active organization.
 */
export async function resolveActiveOrganizationId(db: MeshDb, userId: string): Promise<string | null> {
  return (await findEarliestMembership(db, userId)) ?? (await ensurePersonalWorkspace(db, userId));
}

/**
 * Removes everything an account accrued before its email was proven: memberships, invitations it
 * sent, and its personal workspace (which cascades to that workspace's members and agents).
 * Better Auth already removes the account's password/OAuth links and sessions on code sign-in.
 */
export async function revokePreVerificationAccess(db: MeshDb, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(schema.member).where(eq(schema.member.userId, userId));
    await tx.delete(schema.invitation).where(eq(schema.invitation.inviterId, userId));
    await tx
      .delete(schema.organization)
      .where(eq(schema.organization.id, personalWorkspaceIds(userId).organizationId));
  });
}

async function findUnverifiedUserIdByEmail(db: MeshDb, email: string): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(and(eq(schema.user.email, email.toLowerCase()), eq(schema.user.emailVerified, false)))
    .limit(1);
  return row?.id ?? null;
}

async function isEmailVerified(db: MeshDb, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ emailVerified: schema.user.emailVerified })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return row?.emailVerified === true;
}

type HookContext = { body?: unknown } | null | undefined;

function emailFrom(data: { email?: unknown }, context: HookContext): string | null {
  if (typeof data.email === "string") return data.email;
  const body = context?.body as { email?: unknown } | undefined;
  return typeof body?.email === "string" ? body.email : null;
}

/**
 * Better Auth `databaseHooks` for workspaces. Only verified users get a workspace or an active
 * organization. Password sign-ups are unverified until they confirm an emailed code; code and
 * Google sign-ups are verified on creation.
 *
 * On sign-up Better Auth creates the session before `user.create.after` runs (after-hooks are
 * queued until the request's work finishes), so the session hook also creates the workspace.
 * This relies on the drizzle adapter running without transactions (its default), so the user
 * row is already committed when the hooks query it.
 */
export function personalWorkspaceHooks(db: MeshDb, opts: { autoVerifyNewUsers?: boolean } = {}) {
  return {
    user: {
      create: {
        // Development only: new users count as verified (no email round trip).
        before: async <U extends { emailVerified?: boolean }>(user: U) => {
          if (!opts.autoVerifyNewUsers || user.emailVerified) return;
          return { data: { ...user, emailVerified: true } };
        },
        after: async (user: { id: string; emailVerified?: boolean }) => {
          if (user.emailVerified) await ensurePersonalWorkspace(db, user.id);
        },
      },
      update: {
        // First proof of the email (verify-email, or code sign-in on an unverified account):
        // drop anything the account was granted before the proof. The update data carries no
        // user id, so the user is found by the email in the data or the request body.
        before: async (data: { emailVerified?: unknown; email?: unknown }, context: HookContext) => {
          if (data.emailVerified !== true) return;
          const email = emailFrom(data, context);
          if (!email) return;
          const userId = await findUnverifiedUserIdByEmail(db, email);
          if (userId) await revokePreVerificationAccess(db, userId);
        },
      },
    },
    session: {
      create: {
        before: async <S extends { userId: string; activeOrganizationId?: unknown }>(session: S) => {
          if (session.activeOrganizationId) return;
          if (!(await isEmailVerified(db, session.userId))) return;
          const activeOrganizationId = await resolveActiveOrganizationId(db, session.userId);
          if (!activeOrganizationId) return;
          return { data: { ...session, activeOrganizationId } };
        },
      },
    },
  };
}
