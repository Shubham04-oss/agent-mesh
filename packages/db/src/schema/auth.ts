import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { orchestrationModeEnum, teamKindEnum } from "./enums";

/**
 * Auth and tenancy. WorkOS User Management is the source of truth for users, organizations and
 * memberships; these tables mirror them keyed by WorkOS ids (user.id = WorkOS user id,
 * organization.workos_organization_id, member.id = WorkOS membership id), written on sign-in and
 * by the WorkOS webhook. Lives in AWS RDS/Aurora Postgres (pooled via Cloudflare Hyperdrive).
 */
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * WorkOS webhook events already applied (idempotency by event id). Users, organizations and
 * memberships themselves live in WorkOS; the tables above are Postgres mirrors keyed by WorkOS ids.
 */
export const workosWebhookEvents = pgTable("workos_webhook_events", {
  id: text("id").primaryKey(),
  event: text("event").notNull(),
  receivedAt: timestamp("received_at").notNull().defaultNow(),
});

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").unique(),
  logo: text("logo"),
  /** Optional WorkOS org ID when enterprise customer upgrades to WorkOS Admin Portal / SCIM. */
  workosOrganizationId: text("workos_organization_id").unique(),
  metadata: text("metadata"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("member_org_user_idx").on(table.organizationId, table.userId)],
);

export const team = pgTable(
  "team",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug"),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /**
     * Unified team model:
     * - `human`: people-only team (e.g. Founders, Engineering)
     * - `hybrid`: humans + specialist bots collaborating together
     * - `agentic`: pure autonomous bot squad supervised by an org/owner
     */
    kind: teamKindEnum("kind").notNull().default("human"),
    orchestrationMode: orchestrationModeEnum("orchestration_mode")
      .notNull()
      .default("peer_mesh"),
    leadAgentId: text("lead_agent_id"),
    /** Shared read-only skills/runbooks in R2 mounted into `/home/agent/skills-ro/<slug>/`. */
    r2SkillsPrefix: text("r2_skills_prefix"),
    memberCount: integer("member_count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => [index("team_org_idx").on(table.organizationId)],
);

export const teamMember = pgTable(
  "team_member",
  {
    id: text("id").primaryKey(),
    teamId: text("team_id")
      .notNull()
      .references(() => team.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"), // lead | supervisor | member
    membershipKey: text("membership_key"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [index("team_member_pair_idx").on(table.teamId, table.userId)],
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull().default("member"),
    teamId: text("team_id").references(() => team.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"), // pending | accepted | rejected | canceled
    expiresAt: timestamp("expires_at").notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("invitation_org_email_idx").on(table.organizationId, table.email),
  ],
);

export const ssoProvider = pgTable("sso_provider", {
  id: text("id").primaryKey(),
  issuer: text("issuer").notNull(),
  domain: text("domain").notNull(),
  oidcConfig: text("oidc_config"),
  samlConfig: text("saml_config"),
  userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
  providerId: text("provider_id").notNull().unique(),
  organizationId: text("organization_id").references(() => organization.id, {
    onDelete: "cascade",
  }),
});
