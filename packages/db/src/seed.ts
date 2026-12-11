import { createDb, schema } from "./index";

async function seed() {
  const url =
    process.env.DATABASE_URL ??
    "postgres://postgres:postgres@localhost:5432/agent_mesh";
  const db = createDb(url);

  try {
    console.log("[seed] seeding playground org, teams, agents, grants, and routine...");

    await db
      .insert(schema.organization)
      .values({
        id: "org-demo",
        name: "Acme AI",
        slug: "acme-ai",
      })
      .onConflictDoNothing();

    await db
      .insert(schema.team)
      .values([
        {
          id: "team-eng",
          name: "Engineering",
          slug: "engineering",
          organizationId: "org-demo",
          kind: "hybrid",
          orchestrationMode: "peer_mesh",
          r2SkillsPrefix: "orgs/org-demo/teams/engineering/skills/",
        },
        {
          id: "team-research-squad",
          name: "Overnight Research Squad",
          slug: "overnight-research",
          organizationId: "org-demo",
          kind: "agentic",
          orchestrationMode: "coordinator",
          leadAgentId: "agent-system-triage",
          r2SkillsPrefix: "orgs/org-demo/teams/overnight-research/skills/",
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(schema.agents)
      .values([
        {
          id: "agent-alice",
          organizationId: "org-demo",
          primaryTeamId: "team-eng",
          name: "Alice Personal Agent",
          slug: "alice-personal",
          kind: "personal",
          runtimeType: "cloudflare_mastra",
          defaultProvider: "mastra",
          r2HomePrefix: "agents/agent-alice/home/",
          // Seeded playground agents count as onboarded; /welcome is for new accounts.
          onboardedAt: new Date(),
        },
        {
          id: "agent-bob",
          organizationId: "org-demo",
          primaryTeamId: "team-eng",
          name: "Bob Personal Agent",
          slug: "bob-personal",
          kind: "personal",
          runtimeType: "cloudflare_mastra",
          defaultProvider: "mastra",
          r2HomePrefix: "agents/agent-bob/home/",
          onboardedAt: new Date(),
        },
        {
          id: "agent-system-triage",
          organizationId: "org-demo",
          primaryTeamId: "team-research-squad",
          name: "Org Triage & Digest Bot",
          slug: "org-triage",
          kind: "system",
          runtimeType: "cloudflare_mastra",
          defaultProvider: "mastra",
          r2HomePrefix: "agents/agent-system-triage/home/",
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(schema.teamAgents)
      .values([
        {
          id: "ta-eng-alice",
          teamId: "team-eng",
          agentId: "agent-alice",
          role: "personal_member",
          canRespondToExternal: false,
        },
        {
          id: "ta-eng-bob",
          teamId: "team-eng",
          agentId: "agent-bob",
          role: "personal_member",
          canRespondToExternal: false,
        },
        {
          id: "ta-squad-triage",
          teamId: "team-research-squad",
          agentId: "agent-system-triage",
          role: "lead",
          canRespondToExternal: true,
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(schema.agentGrants)
      .values([
        {
          id: "grant-alice-to-bob",
          organizationId: "org-demo",
          subjectType: "agent",
          subjectId: "agent-alice",
          targetType: "agent",
          targetId: "agent-bob",
          scopes: ["ask", "delegate"],
          memoryBoundary: "work_only",
          requireApproval: "external_actions",
          maxTasksPerHour: 60,
        },
        {
          id: "grant-bob-to-alice",
          organizationId: "org-demo",
          subjectType: "agent",
          subjectId: "agent-bob",
          targetType: "agent",
          targetId: "agent-alice",
          scopes: ["ask", "delegate"],
          memoryBoundary: "work_only",
          requireApproval: "external_actions",
          maxTasksPerHour: 60,
        },
      ])
      .onConflictDoNothing();

    await db
      .insert(schema.routines)
      .values({
        id: "routine-morning-standup",
        organizationId: "org-demo",
        agentId: "agent-alice",
        teamId: "team-eng",
        name: "Morning Teammate Standup Sync",
        cronExpression: "0 9 * * 1-5",
        timezone: "UTC",
        prompt:
          "Ask agent-bob for overnight engineering updates and summarize blockers for the morning standup.",
        offlinePolicy: "queue_for_local",
        enabled: true,
      })
      .onConflictDoNothing();

    // Composio trigger instance routed to agent-alice (the e2e suite signs a V3 webhook for it).
    await db
      .insert(schema.triggerSubscriptions)
      .values({
        id: "tsub-demo-linear-assigned",
        organizationId: "org-demo",
        targetAgentId: "agent-alice",
        externalTriggerId: "ti_demo_linear_assigned",
        triggerType: "LINEAR_ISSUE_ASSIGNED_TRIGGER",
        enabled: true,
      })
      .onConflictDoNothing();

    console.log("[seed] done! Seeded org-demo with agent-alice <-> agent-bob + agent-system-triage.");
  } finally {
    await db.$client.end();
  }
}

seed().catch((err) => {
  console.error("[seed] failed:", err);
  process.exit(1);
});
