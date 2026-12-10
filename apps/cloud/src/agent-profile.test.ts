import { describe, expect, it } from "vitest";
import { AgentProfilePatchSchema, buildAgentProfileChange, connectedToolkitSlugs, type AgentProfileRow } from "./agent-profile.js";

const agent: AgentProfileRow = {
  id: "agent_u1",
  organizationId: "org_1",
  ownerUserId: "u1",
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
