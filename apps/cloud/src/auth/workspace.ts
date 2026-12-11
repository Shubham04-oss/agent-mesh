import { asc, eq, isNotNull, and } from "drizzle-orm";
import { schema, type MeshDb } from "@agent-mesh/db";
import type { User } from "@workos-inc/node";
import type { WorkOSClient } from "./workos.js";

/**
 * WorkOS is the source of truth for users, organizations and memberships. Postgres keeps mirrors
 * keyed by WorkOS ids (user.id = WorkOS user id, organization.workos_organization_id,
 * member.id = WorkOS membership id), written on sign-in and by the WorkOS webhook.
 */

export function displayName(user: Pick<User, "name" | "firstName" | "lastName" | "email">): string {
  const full = [user.firstName, user.lastName].filter(Boolean).join(" ");
  return user.name || full || user.email.split("@")[0] || user.email;
}

export async function upsertUserMirror(
  db: MeshDb,
  user: Pick<User, "id" | "email" | "emailVerified" | "name" | "firstName" | "lastName" | "profilePictureUrl">,
): Promise<void> {
  const values = {
    id: user.id,
    email: user.email.toLowerCase(),
    name: displayName(user),
    emailVerified: user.emailVerified,
    image: user.profilePictureUrl ?? null,
    updatedAt: new Date(),
  };
  await db
    .insert(schema.user)
    .values(values)
    .onConflictDoUpdate({
      target: schema.user.id,
      set: { email: values.email, name: values.name, emailVerified: values.emailVerified, image: values.image, updatedAt: values.updatedAt },
    });
}

/** Our organization id for a WorkOS organization id, or null when it isn't mirrored. */
export async function orgIdForWorkOS(db: MeshDb, workosOrganizationId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(eq(schema.organization.workosOrganizationId, workosOrganizationId))
    .limit(1);
  return row?.id ?? null;
}

/** Mirrors a WorkOS organization (our id = its externalId when set, else org_<workos id>). */
export async function upsertOrgMirror(
  db: MeshDb,
  org: { id: string; name: string; externalId?: string | null },
): Promise<string> {
  const existing = await orgIdForWorkOS(db, org.id);
  if (existing) {
    await db.update(schema.organization).set({ name: org.name }).where(eq(schema.organization.id, existing));
    return existing;
  }
  const id = org.externalId || `org_${org.id}`;
  await db
    .insert(schema.organization)
    .values({ id, name: org.name, workosOrganizationId: org.id })
    .onConflictDoUpdate({ target: schema.organization.id, set: { name: org.name, workosOrganizationId: org.id } });
  return id;
}

export async function upsertMembershipMirror(
  db: MeshDb,
  m: { id: string; organizationId: string; userId: string; role: string },
): Promise<void> {
  await db
    .insert(schema.member)
    .values(m)
    .onConflictDoNothing();
}

export function personalWorkspaceIds(userId: string) {
  return { organizationId: `org_personal_${userId}`, slug: `personal-${userId.toLowerCase()}` };
}

/**
 * Creates the user's personal workspace: a WorkOS organization (externalId = our org id) plus
 * the user's membership, mirrored in Postgres. The membership is only created together with a
 * newly created workspace (or to finish one whose creation was interrupted), so a membership that
 * was removed later is never re-granted. Returns the WorkOS organization id, or null when the
 * workspace already existed.
 */
export async function ensurePersonalWorkspace(
  db: MeshDb,
  workos: WorkOSClient,
  userId: string,
): Promise<string | null> {
  const ids = personalWorkspaceIds(userId);
  await db
    .insert(schema.organization)
    .values({ id: ids.organizationId, name: "Personal workspace", slug: ids.slug })
    .onConflictDoNothing();
  const [row] = await db
    .select({ workosId: schema.organization.workosOrganizationId, createdAt: schema.organization.createdAt })
    .from(schema.organization)
    .where(eq(schema.organization.id, ids.organizationId));
  if (!row || row.workosId) return null; // created before: never re-grant
  // Concurrent first sign-ins share this key (same mirror row) and get the same WorkOS org.
  const org = await workos.organizations.createOrganization(
    { name: "Personal workspace", externalId: ids.organizationId },
    { idempotencyKey: `personal-workspace-${userId}-${row.createdAt.getTime()}` },
  );
  await db
    .update(schema.organization)
    .set({ workosOrganizationId: org.id })
    .where(eq(schema.organization.id, ids.organizationId));
  const membership = await workos.userManagement.createOrganizationMembership({ organizationId: org.id, userId });
  await upsertMembershipMirror(db, {
    id: membership.id,
    organizationId: ids.organizationId,
    userId,
    role: "owner",
  });
  return org.id;
}

/** The user's earliest mirrored membership in a WorkOS-backed org, as a WorkOS organization id. */
export async function earliestWorkOSOrg(db: MeshDb, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ workosId: schema.organization.workosOrganizationId })
    .from(schema.member)
    .innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
    .where(and(eq(schema.member.userId, userId), isNotNull(schema.organization.workosOrganizationId)))
    .orderBy(asc(schema.member.createdAt), asc(schema.member.id))
    .limit(1);
  return row?.workosId ?? null;
}

/** The WorkOS org a new session should be scoped to: earliest membership, else a new personal workspace. */
export async function workspaceForSession(db: MeshDb, workos: WorkOSClient, userId: string): Promise<string | null> {
  return (await earliestWorkOSOrg(db, userId)) ?? (await ensurePersonalWorkspace(db, workos, userId));
}

/** True once the user's personal agent in the org finished onboarding. */
export async function isOnboarded(db: MeshDb, organizationId: string | null, userId: string): Promise<boolean> {
  if (!organizationId) return false;
  const agent = await db.query.agents.findFirst({
    columns: { onboardedAt: true },
    where: (a, { and: andOp, eq: eqOp }) =>
      andOp(eqOp(a.organizationId, organizationId), eqOp(a.ownerUserId, userId), eqOp(a.kind, "personal")),
  });
  return Boolean(agent?.onboardedAt);
}

/**
 * Removes everything an account accrued before its email was proven: WorkOS memberships (and
 * their mirrors), invitations it sent, and any personal workspace mirror it already had.
 */
export async function revokePreVerificationAccess(db: MeshDb, workos: WorkOSClient, userId: string): Promise<void> {
  const memberships = await workos.userManagement.listOrganizationMemberships({ userId });
  for (const m of memberships.data) await workos.userManagement.deleteOrganizationMembership(m.id);
  // The old personal workspace may hold members granted before the proof: delete it entirely.
  const [personal] = await db
    .select({ workosId: schema.organization.workosOrganizationId })
    .from(schema.organization)
    .where(eq(schema.organization.id, personalWorkspaceIds(userId).organizationId));
  if (personal?.workosId) await workos.organizations.deleteOrganization(personal.workosId);
  await db.transaction(async (tx) => {
    await tx.delete(schema.member).where(eq(schema.member.userId, userId));
    await tx.delete(schema.invitation).where(eq(schema.invitation.inviterId, userId));
    await tx.delete(schema.organization).where(eq(schema.organization.id, personalWorkspaceIds(userId).organizationId));
  });
}
