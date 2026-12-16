import process from "node:process";
import { getOidcNextAuthProviderId } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import type { PrismaOidcProviderRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import type { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import type { IFeatureRepository } from "@calcom/features/flags/repositories/PrismaFeatureRepository";
import type { OidcProviderPublicDto } from "@calcom/lib/dto/OidcProviderDto";
import type { OidcLinkedUserDto } from "@calcom/lib/dto/OidcSignInDto";
import { emailSchema } from "@calcom/lib/emailSchema";
import logger from "@calcom/lib/logger";
import { randomString } from "@calcom/lib/random";
import slugify from "@calcom/lib/slugify";

const log = logger.getSubLogger({ prefix: ["auth", "oidc", "OidcSignInService"] });

const DISABLE_SIGNUP_FEATURE = "disable-signup";
const USERNAME_SUFFIX_LENGTH = 6;

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

function readEmail(
  claims: Record<string, unknown>
): { email: string; localPart: string; domain: string } | null {
  const email = readText(claims.email)?.toLowerCase();
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  return { email, localPart: email.slice(0, at), domain: email.slice(at + 1) };
}

function isDomainAllowed(provider: OidcProviderPublicDto, domain: string): boolean {
  if (provider.allowedDomains.length === 0) return true;
  return provider.allowedDomains.some((allowed) => allowed.trim().toLowerCase() === domain);
}

export type OidcSignInError =
  | "unknown-provider"
  | "missing-email"
  | "unverified-email"
  | "oidc-account-exists"
  | "oidc-signup-not-allowed"
  | "user-account-locked";

export type OidcSignInResult =
  | { allowed: true; user: OidcLinkedUserDto; isNewUser: boolean }
  | { allowed: false; error: OidcSignInError };

export interface OidcSignInInput {
  /** The next-auth provider id, `oidc-<provider id>`, which is also the value of `Account.provider`. */
  provider: string;
  /** The `sub` claim. */
  providerAccountId: string;
  /** The claims of the verified ID token, as the provider sent them. */
  claims: Record<string, unknown>;
}

export interface IOidcSignInServiceDeps {
  providerRepository: Pick<PrismaOidcProviderRepository, "findEnabled">;
  signInRepository: Pick<
    PrismaOidcSignInRepository,
    "findUserByAccount" | "findUserIdByEmailIncludeSecondaryEmails" | "createUserWithAccount"
  >;
  featureRepository: Pick<IFeatureRepository, "checkIfFeatureIsEnabledGlobally">;
}

export class OidcSignInService {
  constructor(private readonly deps: IOidcSignInServiceDeps) {}

  /**
   * Decides one OIDC login. It never links a login to an existing user by email: the only way to
   * an existing user is the Account row for this provider and this sub (#131 criterion 28).
   */
  async signIn({ provider, providerAccountId, claims }: OidcSignInInput): Promise<OidcSignInResult> {
    const providers = await this.deps.providerRepository.findEnabled();
    const oidcProvider = providers.find(({ id }) => getOidcNextAuthProviderId(id) === provider);
    if (!oidcProvider) return this.reject("unknown-provider", provider);

    const address = readEmail(claims);
    if (!address) return this.reject("missing-email", provider);

    // Only the boolean counts. A string "true" is not accepted (#175, Decision 4).
    if (claims.email_verified !== true) return this.reject("unverified-email", provider);

    const linkedUser = await this.deps.signInRepository.findUserByAccount({ provider, providerAccountId });
    // The same code that the password login throws for a locked user (ErrorCode.UserAccountLocked).
    if (linkedUser?.locked) return this.reject("user-account-locked", provider);
    if (linkedUser) return { allowed: true, user: linkedUser, isNewUser: false };

    const existingUserId = await this.deps.signInRepository.findUserIdByEmailIncludeSecondaryEmails(
      address.email
    );
    if (existingUserId !== null) return this.reject("oidc-account-exists", provider);

    if (await this.isSignupDisabledSiteWide()) return this.reject("oidc-signup-not-allowed", provider);
    if (!oidcProvider.allowSignup || !isDomainAllowed(oidcProvider, address.domain)) {
      return this.reject("oidc-signup-not-allowed", provider);
    }

    // The email of a new user becomes a mail recipient. readEmail accepts any text around one last
    // "@", so "a@b.com,c@d.com" would pass the domain check as d.com. The claim is checked before it
    // is lower-cased, because a non-ASCII letter can lower-case to an ASCII one, which gives an
    // address that the provider never sent.
    if (!emailSchema.safeParse(readText(claims.email)).success) {
      return this.reject("missing-email", provider);
    }

    const name = readText(claims.name) ?? readText(claims.preferred_username) ?? address.localPart;
    const newUser = await this.deps.signInRepository.createUserWithAccount({
      provider,
      providerAccountId,
      email: address.email,
      name,
      username: `${slugify(name)}-${randomString(USERNAME_SUFFIX_LENGTH).toLowerCase()}`,
    });
    // Another request took the email or this sub between the lookups and the write.
    if (!newUser) return this.reject("oidc-account-exists", provider);

    return { allowed: true, user: newUser, isNewUser: true };
  }

  private async isSignupDisabledSiteWide(): Promise<boolean> {
    if (process.env.NEXT_PUBLIC_DISABLE_SIGNUP === "true") return true;
    return this.deps.featureRepository.checkIfFeatureIsEnabledGlobally(DISABLE_SIGNUP_FEATURE);
  }

  // The log has the provider and the reason only. The email and the sub are personal data.
  private reject(error: OidcSignInError, provider: string): OidcSignInResult {
    log.warn("OIDC sign-in rejected", { provider, error });
    return { allowed: false, error };
  }
}
