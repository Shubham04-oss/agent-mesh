import { describe, expect, it } from "vitest";
import {
  AgentProfilePatchSchema,
  applyAgentProfilePatch,
  buildAgentProfileChange,
  connectedToolkitSlugs,
  type AgentProfileRow,
  type AgentProfileStore,
} from "./agent-profile.js";

const agent: AgentProfileRow = {
  id: "agent_u1",
  organizationId: "org_1",
  ownerUserId: "u1",
  kind: "personal",
  approvalPolicy: "external_actions",
  onboardedAt: null,
};
const now = new Date("2026-12-10T12:00:00Z");

describe("AgentProfilePatchSchema", () => {
  it("trims the name and bounds it to 1–24 characters", () => {
    expect(AgentProfilePatchSchema.parse({ name: "  Atlas  " })).toEqual({ name: "Atlas" });
    expect(AgentProfilePatchSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(AgentProfilePatchSchema.safeParse({ name: "x".repeat(25) }).success).toBe(false);
  });

  it("accepts only known avatars and policies, and onboarded: true", () => {
    expect(AgentProfilePatchSchema.safeParse({ avatar: "gold" }).success).toBe(false);
    expect(AgentProfilePatchSchema.safeParse({ approvalPolicy: "sometimes" }).success).toBe(false);
    expect(AgentProfilePatchSchema.safeParse({ onboarded: false }).success).toBe(false);
    expect(AgentProfilePatchSchema.safeParse({ avatar: "rose", approvalPolicy: "never", onboarded: true }).success).toBe(true);
  });

  it("rejects unknown keys and empty patches", () => {
    expect(AgentProfilePatchSchema.safeParse({ ownerUserId: "u2" }).success).toBe(false);
    expect(AgentProfilePatchSchema.safeParse({}).success).toBe(false);
  });
});

describe("buildAgentProfileChange", () => {
  it("refuses anyone but the owner", () => {
    expect(buildAgentProfileChange(agent, "u2", { name: "Hal" }, now)).toBeNull();
    expect(buildAgentProfileChange({ ...agent, ownerUserId: null }, "u1", { name: "Hal" }, now)).toBeNull();
    // Only personal agents have an owner who may edit them here.
    expect(buildAgentProfileChange({ ...agent, kind: "team" }, "u1", { name: "Hal" }, now)).toBeNull();
  });

  it("audits a changed approval policy, and only a change", () => {
    const changed = buildAgentProfileChange(agent, "u1", { approvalPolicy: "always" }, now);
    expect(changed?.set.approvalPolicy).toBe("always");
    expect(changed?.audit).toEqual({
      action: "agent.approval_policy_changed",
      resourceType: "agent",
      resourceId: "agent_u1",
      metadata: { from: "external_actions", to: "always" },
    });
    expect(buildAgentProfileChange(agent, "u1", { approvalPolicy: "external_actions" }, now)?.audit).toBeUndefined();
  });

  it("sets onboardedAt once", () => {
    expect(buildAgentProfileChange(agent, "u1", { onboarded: true }, now)?.set.onboardedAt).toEqual(now);
    const done = { ...agent, onboardedAt: new Date("2026-01-01T00:00:00Z") };
    expect(buildAgentProfileChange(done, "u1", { onboarded: true }, now)?.set.onboardedAt).toBeUndefined();
  });
});

describe("connectedToolkitSlugs", () => {
  it("keeps only active connections", () => {
    expect(
      connectedToolkitSlugs([
        { slug: "gmail", connection: { isActive: true } },
        { slug: "SLACK", connection: { isActive: true } },
        { slug: "github", connection: { isActive: false } },
        { slug: "notion" },
      ]),
    ).toEqual(["gmail", "slack"]);
  });
});

describe("applyAgentProfilePatch (PATCH /api/me/agent)", () => {
  type Row = AgentProfileRow & { name: string; kind: string };
  function fakeStore(rows: Row[]) {
    const audits: unknown[] = [];
    const store: AgentProfileStore<Row> = {
      findPersonalAgent: async (organizationId, userId) =>
        rows.find((r) => r.organizationId === organizationId && r.ownerUserId === userId && r.kind === "personal"),
      update: async (agentId, organizationId, set) => {
        const row = rows.find((r) => r.id === agentId && r.organizationId === organizationId);
        if (row) Object.assign(row, set);
      },
      insertAudit: async (row) => {
        audits.push(row);
      },
      get: async (agentId) => rows.find((r) => r.id === agentId),
    };
    return { store, audits };
  }
  const own = (): Row => ({ ...agent, name: "Ada's Agent", kind: "personal" });
  const other = (): Row => ({ ...agent, id: "agent_u2", ownerUserId: "u2", name: "Bob's Agent", kind: "personal" });

  it("lets the owner rename and finish onboarding", async () => {
    const { store } = fakeStore([own(), other()]);
    const result = await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u1", body: { name: " Nova ", onboarded: true }, now });
    expect(result.status).toBe(200);
    expect(result.status === 200 && result.agent).toMatchObject({ id: "agent_u1", name: "Nova", onboardedAt: now });
  });

  it("never reaches another user's agent", async () => {
    const rows = [own(), other()];
    const { store } = fakeStore(rows);
    // u3 has no personal agent here: 404, and nobody's agent changes.
    const result = await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u3", body: { name: "Hijack" } });
    expect(result.status).toBe(404);
    expect(rows.map((r) => r.name)).toEqual(["Ada's Agent", "Bob's Agent"]);
    // Another organization's id never matches either.
    expect((await applyAgentProfilePatch(store, { organizationId: "org_2", userId: "u1", body: { name: "X" } })).status).toBe(404);
  });

  it("refuses an agent the caller doesn't own even if the store returned it", async () => {
    const { store } = fakeStore([]);
    store.findPersonalAgent = async () => ({ ...other() });
    const result = await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u1", body: { name: "X" } });
    expect(result.status).toBe(403);
  });

  it("rejects unknown keys and bad values with 400, before touching anything", async () => {
    const rows = [own()];
    const { store, audits } = fakeStore(rows);
    for (const body of [{ ownerUserId: "u2" }, { name: "Ok", organizationId: "org_2" }, { approvalPolicy: "sometimes" }, {}, null, "name"]) {
      expect((await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u1", body })).status).toBe(400);
    }
    expect(rows[0]).toMatchObject({ name: "Ada's Agent", ownerUserId: "u1", organizationId: "org_1" });
    expect(audits).toHaveLength(0);
  });

  it("writes one audit row when the approval policy changes, none otherwise", async () => {
    const { store, audits } = fakeStore([own()]);
    await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u1", body: { approvalPolicy: "external_actions" } });
    expect(audits).toHaveLength(0);
    await applyAgentProfilePatch(store, { organizationId: "org_1", userId: "u1", body: { approvalPolicy: "never" } });
    expect(audits).toEqual([
      {
        organizationId: "org_1",
        actorUserId: "u1",
        action: "agent.approval_policy_changed",
        resourceType: "agent",
        resourceId: "agent_u1",
        metadata: { from: "external_actions", to: "never" },
      },
    ]);
  });
});
