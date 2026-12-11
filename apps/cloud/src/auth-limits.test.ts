import { describe, expect, it } from "vitest";
import {
  BASE_BACKOFF_MS,
  DAY_MS,
  decideSend,
  decideVerify,
  emailLimiterKey,
  emptyLimitState,
  ipRateLimitKey,
  recordVerify,
  SEND_WINDOW_MS,
  type LimitState,
} from "./auth-limits.js";
import { canAccessAgent } from "./agent-access.js";

const T0 = 1_800_000_000_000;

function sendTimes(state: LimitState, times: number[]) {
  const results: boolean[] = [];
  for (const t of times) {
    const d = decideSend(state, t);
    state = d.state;
    results.push(d.allowed);
  }
  return { state, results };
}

describe("send limits", () => {
  it("allows 5 per 15 minutes, then again once the window passes", () => {
    const { state, results } = sendTimes(emptyLimitState(), [0, 1, 2, 3, 4, 5].map((i) => T0 + i * 1000));
    expect(results).toEqual([true, true, true, true, true, false]);
    expect(decideSend(state, T0 + SEND_WINDOW_MS).allowed).toBe(true);
  });

  it("caps at 20 per day", () => {
    const times = Array.from({ length: 21 }, (_, i) => T0 + i * SEND_WINDOW_MS);
    const { results } = sendTimes(emptyLimitState(), times);
    expect(results.filter(Boolean)).toHaveLength(20);
    expect(results[20]).toBe(false);
  });
});

describe("verification failures", () => {
  it("allows 5 free failures, then backs off exponentially", () => {
    let state = emptyLimitState();
    for (let i = 0; i < 4; i++) state = recordVerify(state, false, T0 + i);
    expect(decideVerify(state, T0 + 10).allowed).toBe(true);
    state = recordVerify(state, false, T0 + 10); // 5th failure
    expect(decideVerify(state, T0 + 11).allowed).toBe(false);
    expect(decideVerify(state, T0 + 10 + BASE_BACKOFF_MS).allowed).toBe(true);
    state = recordVerify(state, false, T0 + 10 + BASE_BACKOFF_MS); // 6th: 2 minutes
    expect(state.lockedUntil - (T0 + 10 + BASE_BACKOFF_MS)).toBe(2 * BASE_BACKOFF_MS);
  });

  it("locks the email for the day after 20 failures", () => {
    let state = emptyLimitState();
    for (let i = 0; i < 20; i++) state = recordVerify(state, false, T0 + i);
    expect(state.lockedUntil).toBe(T0 + DAY_MS);
  });

  it("is only reset by a success, not by a new code", () => {
    let state = emptyLimitState();
    for (let i = 0; i < 5; i++) state = recordVerify(state, false, T0 + i);
    state = decideSend(state, T0 + 6).state;
    expect(decideVerify(state, T0 + 7).allowed).toBe(false);
    state = recordVerify(state, true, T0 + 7);
    expect(state).toMatchObject({ failures: [], lockedUntil: 0 });
  });
});

describe("keys", () => {
  it("hashes the normalized email", async () => {
    const key = await emailLimiterKey(" Victim@Example.com ");
    expect(key).toBe(await emailLimiterKey("victim@example.com"));
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("victim");
  });

  it("groups IPv6 by /64 and leaves IPv4 alone", () => {
    expect(ipRateLimitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipRateLimitKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(ipRateLimitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipRateLimitKey("2001:0DB8:0001:0002::ffff")).toBe("2001:db8:1:2::/64");
  });
});

describe("canAccessAgent", () => {
  const caller = { organizationId: "org_1", userId: "u_1" };
  it("allows team/system agents in the caller's org", () => {
    expect(canAccessAgent({ organizationId: "org_1", kind: "system", ownerUserId: null }, caller)).toBe(true);
  });
  it("allows a personal agent only to its owner", () => {
    expect(canAccessAgent({ organizationId: "org_1", kind: "personal", ownerUserId: "u_1" }, caller)).toBe(true);
    expect(canAccessAgent({ organizationId: "org_1", kind: "personal", ownerUserId: "u_2" }, caller)).toBe(false);
    expect(canAccessAgent({ organizationId: "org_1", kind: "personal", ownerUserId: null }, caller)).toBe(false);
  });
  it("denies other orgs, missing agents and callers without an org", () => {
    expect(canAccessAgent({ organizationId: "org_2", kind: "system", ownerUserId: null }, caller)).toBe(false);
    expect(canAccessAgent(undefined, caller)).toBe(false);
    expect(canAccessAgent({ organizationId: "org_1", kind: "system", ownerUserId: null }, { organizationId: null, userId: "u_1" })).toBe(false);
  });
});
