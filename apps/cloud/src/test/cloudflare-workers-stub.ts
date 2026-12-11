// Test-only stand-in for the `cloudflare:workers` runtime module (see vitest.config.ts), so the
// Worker entry can be imported under Node. Classes only need to be extendable.
export class DurableObject<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
export class WorkflowEntrypoint<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
