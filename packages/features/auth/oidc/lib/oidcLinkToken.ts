import { decode, encode } from "next-auth/jwt";
import { z } from "zod";

// A salt of its own derives a key of its own, so a session token can never be read as a link token
// and a link token never as a session.
const LINK_TOKEN_SALT = "cal.diy.oidc-link-token";
export const LINK_TOKEN_MAX_AGE_SECONDS = 10 * 60;

const linkTokenSchema = z.object({
  linkUserId: z.number().int().positive(),
  linkProvider: z.string().min(1),
  linkProviderAccountId: z.string().min(1),
  linkProviderEmail: z.string().min(1),
});

/** What a pending link carries from the provider callback to the confirm (#177 criterion 12). */
export interface OidcLinkTokenPayload {
  userId: number;
  provider: string;
  providerAccountId: string;
  providerEmail: string;
}

/** Encrypts the pending link. The result is a JWE, so the provider email in the URL cannot be read. */
export async function encodeOidcLinkToken(payload: OidcLinkTokenPayload, secret: string): Promise<string> {
  return encode({
    token: {
      linkUserId: payload.userId,
      linkProvider: payload.provider,
      linkProviderAccountId: payload.providerAccountId,
      linkProviderEmail: payload.providerEmail,
    },
    secret,
    salt: LINK_TOKEN_SALT,
    maxAge: LINK_TOKEN_MAX_AGE_SECONDS,
  });
}

/** Returns null for a token that is expired, cannot be decrypted, or does not hold a pending link. */
export async function decodeOidcLinkToken(
  token: string,
  secret: string
): Promise<OidcLinkTokenPayload | null> {
  try {
    const decoded = await decode({ token, secret, salt: LINK_TOKEN_SALT });
    const parsed = linkTokenSchema.safeParse(decoded);
    if (!parsed.success) return null;
    return {
      userId: parsed.data.linkUserId,
      provider: parsed.data.linkProvider,
      providerAccountId: parsed.data.linkProviderAccountId,
      providerEmail: parsed.data.linkProviderEmail,
    };
  } catch {
    return null;
  }
}
