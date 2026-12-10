import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { schema, type MeshDb } from "@agent-mesh/db";
import {
  ensurePersonalWorkspace,
  personalWorkspaceHooks,
  personalWorkspaceIds,
  resolveActiveOrganizationId,
} from "./personal-workspace.js";

/** Drizzle on a fake driver: records every statement and answers SELECTs with `memberRows`. */
function fakeDb(memberRows: string[][] = []) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: sql.startsWith("select") ? memberRows : [] };
    },
    { schema },
  ) as unknown as MeshDb;
  return { db, queries };
}

describe("personalWorkspaceIds", () => {
  it("derives ids and slug from the user id only", () => {
    expect(personalWorkspaceIds("u_123")).toEqual({
      organizationId: "org_personal_u_123",
      memberId: "mem_personal_u_123",
      slug: "personal-u_123",
    });
  });
});

describe("ensurePersonalWorkspace", () => {
  it("inserts the org and an owner membership, both idempotently", async () => {
    const { db, queries } = fakeDb();
    await expect(ensurePersonalWorkspace(db, "u_1")).resolves.toBe("org_personal_u_1");

    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toMatch(/^insert into "organization"/);
    expect(queries[0]?.params).toEqual(
      expect.arrayContaining(["org_personal_u_1", "personal-u_1"]),
    );
    expect(queries[1]?.sql).toMatch(/^insert into "member"/);
    expect(queries[1]?.params).toEqual(
      expect.arrayContaining(["mem_personal_u_1", "org_personal_u_1", "u_1", "owner"]),
    );
    for (const q of queries) expect(q.sql).toMatch(/on conflict do nothing$/);
  });
});

describe("resolveActiveOrganizationId", () => {
  it("returns the earliest existing membership without creating a workspace", async () => {
    const { db, queries } = fakeDb([["org-demo"]]);
    await expect(resolveActiveOrganizationId(db, "u_1")).resolves.toBe("org-demo");

    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toMatch(/order by "member"\."created_at" asc/);
    expect(queries[0]?.sql).toMatch(/limit \$\d+$/);
  });

  it("creates the personal workspace when the user has no membership", async () => {
    const { db, queries } = fakeDb([]);
    await expect(resolveActiveOrganizationId(db, "u_new")).resolves.toBe("org_personal_u_new");
    expect(queries.map((q) => q.sql.slice(0, 20))).toEqual([
      'select "organization',
      'insert into "organiz',
      'insert into "member"',
    ]);
  });
});

describe("personalWorkspaceHooks", () => {
  it("user.create.after provisions the personal workspace", async () => {
    const { db, queries } = fakeDb();
    await personalWorkspaceHooks(db).user.create.after({ id: "u_1" });
    expect(queries.map((q) => q.sql.slice(0, 20))).toEqual([
      'insert into "organiz',
      'insert into "member"',
    ]);
  });

  it("session.create.before keeps an already chosen active organization", async () => {
    const { db, queries } = fakeDb();
    const result = await personalWorkspaceHooks(db).session.create.before({
      userId: "u_1",
      activeOrganizationId: "org-demo",
    });
    expect(result).toBeUndefined();
    expect(queries).toHaveLength(0);
  });

  it("session.create.before sets the active organization when missing", async () => {
    const { db } = fakeDb([["org_personal_u_1"]]);
    const session = { id: "s_1", userId: "u_1", token: "t", activeOrganizationId: null };
    const result = await personalWorkspaceHooks(db).session.create.before(session);
    expect(result).toEqual({ data: { ...session, activeOrganizationId: "org_personal_u_1" } });
  });
});
