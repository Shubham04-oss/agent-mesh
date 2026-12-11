import { describe, expect, it, vi } from "vitest";
import {
  ConflictException,
  GenericServerException,
  RateLimitExceededException,
  UnprocessableEntityException,
} from "@workos-inc/node";
import { readCookie, seal, serializeCookie, unseal } from "./cookies.js";
import { isEmailTaken, mapWorkOSError, weakPasswordFrom } from "./errors.js";
import { safeReturnPath } from "./routes.js";

const PW = "a-cookie-password-that-is-at-least-32-chars";

describe("sealed cookies", () => {
  it("round-trips, and rejects tampering, another purpose, another password and expiry", async () => {
    const value = await seal(PW, "pending", { email: "a@b.co" }, 60);
    expect(await unseal(PW, "pending", value)).toMatchObject({ email: "a@b.co" });
    expect(await unseal(PW, "oauth", value)).toBeNull();
    expect(await unseal(`${PW}x`, "pending", value)).toBeNull();
    expect(await unseal(PW, "pending", `${value.slice(0, -2)}AA`)).toBeNull();
    expect(await unseal(PW, "pending", undefined)).toBeNull();

    vi.useFakeTimers();
    const expiring = await seal(PW, "pending", { email: "a@b.co" }, 1);
    vi.advanceTimersByTime(1500);
    expect(await unseal(PW, "pending", expiring)).toBeNull();
    vi.useRealTimers();
  });

  it("pads to a fixed size so contents don't show in the length", async () => {
    const empty = await seal(PW, "pending", { email: "a@b.co", kind: "magic", token: "" }, 60, 1536);
    const full = await seal(PW, "pending", { email: "a@b.co", kind: "verification", token: "x".repeat(400) }, 60, 1536);
    expect(empty.length).toBe(full.length);
  });

  it("serializes HttpOnly, SameSite=Lax cookies and adds Secure on https", () => {
    const http = serializeCookie(new Request("http://localhost/x"), "n", "v", 10);
    expect(http).toBe("n=v; Path=/; HttpOnly; SameSite=Lax; Max-Age=10");
    expect(serializeCookie(new Request("https://api.example/x"), "n", "v")).toContain("Secure");
    expect(readCookie(new Request("http://x", { headers: { cookie: "a=1; n=v%3D" } }), "n")).toBe("v=");
  });
});

describe("safeReturnPath", () => {
  it("keeps same-origin paths and rejects everything else", () => {
    expect(safeReturnPath("/settings?tab=1")).toBe("/settings?tab=1");
    for (const bad of [undefined, "", "https://evil.example", "//evil.example", "/\\evil.example", "settings", "/a\nb", `/${"a".repeat(600)}`]) {
      expect(safeReturnPath(bad)).toBe("/");
    }
  });
});

describe("WorkOS error mapping", () => {
  const badRequest = (message: string, code?: string) => new GenericServerException(400, message, { code, message }, "req");

  it("maps credential and code failures", () => {
    expect(mapWorkOSError(badRequest("Invalid credentials", "invalid_credentials"), "password")).toMatchObject({ status: 401, code: "invalid_credentials" });
    expect(mapWorkOSError(badRequest("Invalid one-time code", "invalid_one_time_code"), "code")).toMatchObject({ status: 401, code: "invalid_code" });
    expect(mapWorkOSError(badRequest("The code has expired"), "code")).toMatchObject({ status: 401, code: "code_expired" });
  });

  it("maps rate limits and server errors", () => {
    expect(mapWorkOSError(new RateLimitExceededException("slow down", "req", 12), "code")).toMatchObject({ status: 429, retryAfterSeconds: 12 });
    expect(mapWorkOSError(new GenericServerException(503, "down", {}, "req"), "password")).toMatchObject({ status: 500, code: "server_error" });
    expect(mapWorkOSError(new Error("network"), "code")).toMatchObject({ status: 500 });
  });

  it("detects weak passwords and taken emails", () => {
    const weak = new UnprocessableEntityException({ code: "password_strength_error", message: "Password is too weak.", requestID: "r" });
    expect(weakPasswordFrom(weak)).toMatchObject({ status: 400, code: "weak_password", message: "Password is too weak.", field: "password" });
    expect(weakPasswordFrom(new UnprocessableEntityException({ code: "x", message: "Email is invalid", requestID: "r" }))).toBeNull();
    expect(isEmailTaken(new ConflictException({ message: "exists", requestID: "r" }))).toBe(true);
    expect(isEmailTaken(new UnprocessableEntityException({ code: "email_not_available", message: "Email already exists", requestID: "r" }))).toBe(true);
  });
});
