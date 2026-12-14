import process from "node:process";
import { symmetricEncrypt } from "@calcom/lib/crypto";
import type { OidcEncryptionKeyStatusDto } from "@calcom/lib/dto/OidcProviderDto";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";

// symmetricEncrypt reads the key as latin1 bytes for AES-256, which needs exactly 32 of them.
const ENCRYPTION_KEY_BYTES = 32;

type EncryptionKeyReading =
  | { status: "ok"; key: string }
  | { status: Exclude<OidcEncryptionKeyStatusDto, "ok"> };

function readEncryptionKey(): EncryptionKeyReading {
  const key = process.env.CALENDSO_ENCRYPTION_KEY;
  if (!key) return { status: "missing" };
  if (Buffer.from(key, "latin1").length !== ENCRYPTION_KEY_BYTES) return { status: "invalid_length" };
  return { status: "ok", key };
}

function getEncryptionKey(): string {
  const reading = readEncryptionKey();
  if (reading.status === "ok") return reading.key;
  if (reading.status === "missing") {
    throw new ErrorWithCode(
      ErrorCode.InternalServerError,
      "CALENDSO_ENCRYPTION_KEY is not set, so the OIDC client secret cannot be saved"
    );
  }
  throw new ErrorWithCode(
    ErrorCode.InternalServerError,
    `CALENDSO_ENCRYPTION_KEY must be ${ENCRYPTION_KEY_BYTES} bytes long, so the OIDC client secret cannot be saved`
  );
}

/**
 * Lets the admin page warn that secrets cannot be saved before an admin types one in (#152). It reports
 * only the status, never the key or its length.
 */
export function getOidcEncryptionKeyStatus(): OidcEncryptionKeyStatusDto {
  return readEncryptionKey().status;
}

/**
 * Encrypts a client secret for storage. The key is checked here, not at startup, so that an instance
 * with a bad key can still list, enable, disable and test providers (#152).
 */
export function encryptOidcClientSecret(plaintext: string): string {
  return symmetricEncrypt(plaintext, getEncryptionKey());
}
