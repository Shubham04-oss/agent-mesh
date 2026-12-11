import { eq } from "drizzle-orm";
import { schema, type MeshDb } from "@agent-mesh/db";
import type { Event } from "@workos-inc/node";
import type { WorkOSClient } from "./workos.js";
import { orgIdForWorkOS, upsertMembershipMirror, upsertOrgMirror, upsertUserMirror } from "./workspace.js";

/**
 * Applies a verified WorkOS webhook event to the Postgres mirrors, once per event id.
 * Returns false when the event was already applied.
 */
export async function applyWorkOSEvent(db: MeshDb, workos: WorkOSClient, event: Event): Promise<boolean> {
  const [fresh] = await db
    .insert(schema.workosWebhookEvents)
    .values({ id: event.id, event: event.event })
    .onConflictDoNothing()
    .returning({ id: schema.workosWebhookEvents.id });
  if (!fresh) return false;

  try {
    switch (event.event) {
      case "user.created":
      case "user.updated":
        await upsertUserMirror(db, event.data);
        break;
      case "user.deleted":
        await db.delete(schema.user).where(eq(schema.user.id, event.data.id));
        break;
      case "organization.created":
      case "organization.updated":
        await upsertOrgMirror(db, event.data);
        break;
      case "organization.deleted":
        await db.delete(schema.organization).where(eq(schema.organization.workosOrganizationId, event.data.id));
        break;
      case "organization_membership.created":
      case "organization_membership.updated": {
        const m = event.data;
        if (m.status !== "active") {
          await db.delete(schema.member).where(eq(schema.member.id, m.id));
          break;
        }
        const organizationId =
          (await orgIdForWorkOS(db, m.organizationId)) ??
          (await upsertOrgMirror(db, await workos.organizations.getOrganization(m.organizationId)));
        const [known] = await db.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, m.userId));
        if (!known) await upsertUserMirror(db, await workos.userManagement.getUser(m.userId));
        await upsertMembershipMirror(db, { id: m.id, organizationId, userId: m.userId, role: m.role?.slug ?? "member" });
        break;
      }
      case "organization_membership.deleted":
        await db.delete(schema.member).where(eq(schema.member.id, event.data.id));
        break;
      default:
        break; // other events are not mirrored
    }
  } catch (err) {
    // Let WorkOS retry: forget the event id so the retry is applied.
    await db.delete(schema.workosWebhookEvents).where(eq(schema.workosWebhookEvents.id, event.id));
    throw err;
  }
  return true;
}
