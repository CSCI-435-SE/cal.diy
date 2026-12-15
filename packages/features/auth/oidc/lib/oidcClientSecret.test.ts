import { symmetricDecrypt } from "@calcom/lib/crypto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptOidcClientSecret, getOidcEncryptionKeyStatus } from "./oidcClientSecret";

const VALID_KEY = "abcdefghijklmnopqrstuvwxyz012345";
const SECRET = "keycloak-client-secret-value";

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to throw");
}

describe("encryptOidcClientSecret", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns ciphertext that decrypts to the secret with CALENDSO_ENCRYPTION_KEY", () => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", VALID_KEY);

    const ciphertext = encryptOidcClientSecret(SECRET);

    expect(ciphertext).not.toContain(SECRET);
    expect(symmetricDecrypt(ciphertext, VALID_KEY)).toBe(SECRET);
  });

  it("measures the key in latin1 bytes, as symmetricEncrypt does, so a 32-character non-ASCII key is valid", () => {
    const nonAsciiKey = `éé${"a".repeat(30)}`;
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", nonAsciiKey);

    expect(symmetricDecrypt(encryptOidcClientSecret(SECRET), nonAsciiKey)).toBe(SECRET);
  });

  it("produces different ciphertext each time, so equal secrets are not visible in the database", () => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", VALID_KEY);

    expect(encryptOidcClientSecret(SECRET)).not.toBe(encryptOidcClientSecret(SECRET));
  });

  it.each([
    ["missing", "", "CALENDSO_ENCRYPTION_KEY is not set"],
    ["31 bytes", VALID_KEY.slice(1), "CALENDSO_ENCRYPTION_KEY must be 32 bytes long"],
    ["33 bytes", `${VALID_KEY}x`, "CALENDSO_ENCRYPTION_KEY must be 32 bytes long"],
  ])("throws a server error naming the variable when the key is %s", (_, key, message) => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", key);

    const error = captureError(() => encryptOidcClientSecret(SECRET));

    expect(error).toBeInstanceOf(ErrorWithCode);
    expect(error).toMatchObject({
      code: ErrorCode.InternalServerError,
      message: expect.stringContaining(message),
    });
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect((error as Error).message).not.toContain(SECRET);
    expect((error as Error).message).not.toContain(key || "unused");
  });

  it("throws when the variable is not defined at all", () => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", undefined);

    expect(() => encryptOidcClientSecret(SECRET)).toThrow("CALENDSO_ENCRYPTION_KEY is not set");
  });
});

describe("getOidcEncryptionKeyStatus", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["a 32-byte key", "ok", VALID_KEY],
    ["a 32-byte non-ASCII key measured in latin1", "ok", `éé${"a".repeat(30)}`],
    ["an empty key", "missing", ""],
    ["an undefined key", "missing", undefined],
    ["a 31-byte key", "invalid_length", VALID_KEY.slice(1)],
    ["a 33-byte key", "invalid_length", `${VALID_KEY}x`],
  ])("reports %s as %s", (_, status, key) => {
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", key);

    expect(getOidcEncryptionKeyStatus()).toBe(status);
  });
});
