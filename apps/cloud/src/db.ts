import { createDb, type MeshDb } from "@agent-mesh/db";
import type { Env } from "./env.js";

/** Postgres via Cloudflare Hyperdrive in production, DATABASE_URL locally. */
export function createDbFromEnv(env: Env) {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing HYPERDRIVE binding or DATABASE_URL");
  }
  return createDb(connectionString);
}

/** Runs fn with a request-scoped Postgres pool and always closes it. */
export async function withDb<T>(env: Env, fn: (db: MeshDb) => Promise<T>): Promise<T> {
  const db = createDbFromEnv(env);
  try {
    return await fn(db);
  } finally {
    await db.$client.end();
  }
}
