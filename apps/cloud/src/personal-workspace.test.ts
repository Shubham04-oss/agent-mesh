import { describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/pg-proxy";
import { schema, type MeshDb } from "@agent-mesh/db";
import { personalWorkspaceHooks, personalWorkspaceIds } from "./personal-workspace.js";

// Behaviour that needs a real database (workspace creation, no re-grant, cleanup on first
// verification) is covered in integration.test.ts against Postgres.

/** Drizzle on a fake driver: records every statement and answers SELECTs with `rows`. */
function fakeDb(rows: unknown[][] = []) {
  const queries: string[] = [];
  const db = drizzle(
    async (sql) => {
      queries.push(sql);
      return { rows: sql.startsWith("select") ? rows : [] };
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

describe("personalWorkspaceHooks", () => {
  it("user.create.after does nothing for an unverified (password sign-up) user", async () => {
    const { db, queries } = fakeDb();
    await personalWorkspaceHooks(db).user.create.after({ id: "u_1", emailVerified: false });
    expect(queries).toEqual([]);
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

  it("session.create.before gives an unverified user no workspace and no active org", async () => {
    const { db, queries } = fakeDb([[false]]);
    const result = await personalWorkspaceHooks(db).session.create.before({ userId: "u_1" });
    expect(result).toBeUndefined();
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/^select "email_verified" from "user"/);
  });

  it("user.create.before marks new users verified only when auto-verify is on (development)", async () => {
    const { db } = fakeDb();
    expect(await personalWorkspaceHooks(db).user.create.before({ emailVerified: false })).toBeUndefined();
    expect(
      await personalWorkspaceHooks(db, { autoVerifyNewUsers: true }).user.create.before({ emailVerified: false }),
    ).toEqual({ data: { emailVerified: true } });
  });

  it("user.update.before ignores updates that don't verify the email", async () => {
    const { db, queries } = fakeDb();
    await personalWorkspaceHooks(db).user.update.before({ name: "x" } as never, null);
    expect(queries).toEqual([]);
  });
});
