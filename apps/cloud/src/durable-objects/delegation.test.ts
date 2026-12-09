import { describe, expect, it } from "vitest";
import { MAX_DELEGATION_HOP_DEPTH } from "@agent-mesh/shared";
import { decideNextHop } from "./delegation.js";

describe("decideNextHop", () => {
  it("rejects unknown parent tasks", () => {
    expect(decideNextHop(null).ok).toBe(false);
  });

  it("increments stored depth and keeps stored root", () => {
    expect(decideNextHop({ hopDepth: 2, rootTaskId: "root_1" })).toEqual({
      ok: true,
      hopDepth: 3,
      rootTaskId: "root_1",
    });
  });

  it("allows reaching the max and rejects beyond it", () => {
    expect(decideNextHop({ hopDepth: MAX_DELEGATION_HOP_DEPTH - 1, rootTaskId: "r" }).ok).toBe(true);
    expect(decideNextHop({ hopDepth: MAX_DELEGATION_HOP_DEPTH, rootTaskId: "r" }).ok).toBe(false);
  });
});
