/**
 * @vitest-environment node
 */
// jsdom's TextEncoder returns a Uint8Array from another realm, which jose rejects; the real code runs in Node.
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import signJwt from "./signJwt";
import verifyJwt from "./verifyJwt";

describe("verifyJwt", () => {
  const originalKey = process.env.CALENDSO_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.CALENDSO_ENCRYPTION_KEY = "a".repeat(32);
  });

  afterEach(() => {
    process.env.CALENDSO_ENCRYPTION_KEY = originalKey;
    vi.useRealTimers();
  });

  it("returns the email that signJwt signed", async () => {
    const token = await signJwt({ email: "user@example.com" });

    const { payload } = await verifyJwt(token);

    expect(payload.email).toBe("user@example.com");
  });

  it("rejects a token whose payload was changed", async () => {
    const [header, , signature] = (await signJwt({ email: "user@example.com" })).split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ email: "attacker@example.com" })).toString("base64url");

    await expect(verifyJwt(`${header}.${forgedPayload}.${signature}`)).rejects.toThrow();
  });

  it("rejects a token signed with another key", async () => {
    process.env.CALENDSO_ENCRYPTION_KEY = "b".repeat(32);
    const token = await signJwt({ email: "user@example.com" });
    process.env.CALENDSO_ENCRYPTION_KEY = "a".repeat(32);

    await expect(verifyJwt(token)).rejects.toThrow();
  });

  // signJwt sets a 2 minute expiry, so 3 minutes later the TOTP step must start over
  it("rejects a token after it expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const token = await signJwt({ email: "user@example.com" });

    vi.setSystemTime(new Date("2026-12-07T12:03:00Z"));

    await expect(verifyJwt(token)).rejects.toThrow();
  });
});
