import { DurableObject } from "cloudflare:workers";
import {
  decideSend,
  decideVerify,
  emptyLimitState,
  recordVerify,
  type LimitDecision,
  type LimitState,
} from "../auth-limits.js";
import type { Env } from "../env.js";

/** One instance per email (named by emailLimiterKey). Holds the send and failure counters. */
export class AuthLimiterDO extends DurableObject<Env> {
  private async load(): Promise<LimitState> {
    return (await this.ctx.storage.get<LimitState>("state")) ?? emptyLimitState();
  }

  async trySend(): Promise<LimitDecision> {
    const { state, ...decision } = decideSend(await this.load(), Date.now());
    await this.ctx.storage.put("state", state);
    return decision;
  }

  async checkVerify(): Promise<LimitDecision> {
    return decideVerify(await this.load(), Date.now());
  }

  async recordVerify(ok: boolean): Promise<void> {
    await this.ctx.storage.put("state", recordVerify(await this.load(), ok, Date.now()));
  }
}
