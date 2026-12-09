import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index.js";

/**
 * Creates a Drizzle Postgres client compatible with both
 * Cloudflare Hyperdrive (passing env.HYPERDRIVE.connectionString)
 * and direct AWS RDS/Aurora Postgres connections.
 */
export function createDb(connectionString: string) {
  const client = postgres(connectionString, {
    prepare: false, // Required for Cloudflare Hyperdrive / transaction pooling
    max: 5,
  });
  return drizzle(client, { schema });
}

export type MeshDb = ReturnType<typeof createDb>;
