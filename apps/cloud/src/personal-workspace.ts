import { asc, eq } from "drizzle-orm";
import { schema, type MeshDb } from "@agent-mesh/db";

/**
 * Every user gets one private organization ("personal workspace") they own.
 * Ids and slug are derived from the user id (never the email), so creating it
 * is idempotent: a second call hits the primary keys and does nothing.
 */
export function personalWorkspaceIds(userId: string) {
  return {
    organizationId: `org_personal_${userId}`,
    memberId: `mem_personal_${userId}`,
    slug: `personal-${userId}`,
  };
}

/** Creates the user's personal workspace and owner membership if missing; returns its organization id. */
export async function ensurePersonalWorkspace(db: MeshDb, userId: string): Promise<string> {
  const ids = personalWorkspaceIds(userId);
  await db
    .insert(schema.organization)
    .values({ id: ids.organizationId, name: "Personal workspace", slug: ids.slug })
    .onConflictDoNothing();
  await db
    .insert(schema.member)
    .values({ id: ids.memberId, organizationId: ids.organizationId, userId, role: "owner" })
    .onConflictDoNothing();
  return ids.organizationId;
}

/** The organization a new session should start in: the user's earliest membership, else a fresh personal workspace. */
export async function resolveActiveOrganizationId(db: MeshDb, userId: string): Promise<string> {
  const [earliest] = await db
    .select({ organizationId: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(asc(schema.member.createdAt), asc(schema.member.id))
    .limit(1);
  return earliest?.organizationId ?? ensurePersonalWorkspace(db, userId);
}

/**
 * Better Auth `databaseHooks` that give every user a workspace and every new session an active org.
 *
 * On sign-up Better Auth creates the session before `user.create.after` runs (after-hooks are
 * queued until the request's work finishes), so the session hook also creates the workspace
 * when the user has no membership yet. Both paths are idempotent. This relies on the drizzle
 * adapter running without transactions (its default), so the user row is already committed.
 */
export function personalWorkspaceHooks(db: MeshDb) {
  return {
    user: {
      create: {
        after: async (user: { id: string }) => {
          await ensurePersonalWorkspace(db, user.id);
        },
      },
    },
    session: {
      create: {
        before: async <S extends { userId: string; activeOrganizationId?: unknown }>(session: S) => {
          if (session.activeOrganizationId) return;
          const activeOrganizationId = await resolveActiveOrganizationId(db, session.userId);
          return { data: { ...session, activeOrganizationId } };
        },
      },
    },
  };
}
