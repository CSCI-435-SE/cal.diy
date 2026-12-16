// @vitest-environment node
import { encode } from "next-auth/jwt";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeOidcLinkToken, encodeOidcLinkToken, LINK_TOKEN_MAX_AGE_SECONDS } from "./oidcLinkToken";

const SECRET = "test-secret-for-the-link-token-0123456789";
const payload = {
  userId: 7,
  provider: "oidc-kc",
  providerAccountId: "kc-sub-1",
  providerEmail: "maria@corp.example",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("the link token (#177 criterion 12)", () => {
  it("round-trips the pending link", async () => {
    const token = await encodeOidcLinkToken(payload, SECRET);

    await expect(decodeOidcLinkToken(token, SECRET)).resolves.toEqual(payload);
  });

  it("is encrypted: neither the email nor the sub can be read from it", async () => {
    const token = await encodeOidcLinkToken(payload, SECRET);
    const readable = token
      .split(".")
      .map((part) => Buffer.from(part, "base64url").toString("latin1"))
      .join(" ");

    expect(readable).not.toContain("maria@corp.example");
    expect(readable).not.toContain("kc-sub-1");
  });

  it("is rejected after 10 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    const token = await encodeOidcLinkToken(payload, SECRET);

    vi.setSystemTime(new Date(Date.parse("2026-12-15T10:00:00Z") + (LINK_TOKEN_MAX_AGE_SECONDS - 30) * 1000));
    await expect(decodeOidcLinkToken(token, SECRET)).resolves.toEqual(payload);

    vi.setSystemTime(new Date(Date.parse("2026-12-15T10:00:00Z") + (LINK_TOKEN_MAX_AGE_SECONDS + 60) * 1000));
    await expect(decodeOidcLinkToken(token, SECRET)).resolves.toBeNull();
  });

  it.each([
    [
      "another secret",
      async () =>
        decodeOidcLinkToken(await encodeOidcLinkToken(payload, SECRET), "another-secret-0123456789"),
    ],
    ["garbage", async () => decodeOidcLinkToken("not-a-token", SECRET)],
    ["an empty string", async () => decodeOidcLinkToken("", SECRET)],
  ])("returns null for a token made with %s", async (_label, run) => {
    await expect(run()).resolves.toBeNull();
  });

  it("does not accept a session token as a link token", async () => {
    const sessionToken = await encode({ token: { sub: "7", email: "maria@gmail.com" }, secret: SECRET });

    await expect(decodeOidcLinkToken(sessionToken, SECRET)).resolves.toBeNull();
  });

  it("returns null for a token with the right salt but no pending link in it", async () => {
    const token = await encode({
      token: { linkUserId: "7" },
      secret: SECRET,
      salt: "cal.diy.oidc-link-token",
    });

    await expect(decodeOidcLinkToken(token, SECRET)).resolves.toBeNull();
  });
});
