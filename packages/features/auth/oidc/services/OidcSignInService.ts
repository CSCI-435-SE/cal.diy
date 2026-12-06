import process from "node:process";
import { getOidcNextAuthProviderId } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import type { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import type { IFeatureRepository } from "@calcom/features/flags/repositories/PrismaFeatureRepository";
import type { OidcProviderPublicDto } from "@calcom/lib/dto/OidcProviderDto";
import type {
  OidcAccountKeyDto,
  OidcLinkCandidateDto,
  OidcLinkedUserDto,
} from "@calcom/lib/dto/OidcSignInDto";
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

// The column for the owned domains waits for a yes on the schema change (#176). Until it exists the
// repository sends no list, and a provider with no list links nobody.
type OidcSignInProvider = OidcProviderPublicDto & { ownedDomains?: string[] };

/**
 * The auto-link rule (#131 criterion 27a, ADR-004). The caller has already checked that the
 * provider verified the email.
 */
function canAutoLink(provider: OidcSignInProvider, domain: string, candidate: OidcLinkCandidateDto): boolean {
  const ownedDomains = provider.ownedDomains ?? [];
  if (!ownedDomains.some((owned) => owned.trim().toLowerCase() === domain)) return false;
  if (candidate.role === "ADMIN") return false;
  // An account whose own email was never verified can belong to a person who registered with the
  // address of somebody else and still knows the password (#176, question 5).
  return candidate.emailVerified;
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
  providerRepository: { findEnabled(): Promise<OidcSignInProvider[]> };
  signInRepository: Pick<
    PrismaOidcSignInRepository,
    | "findUserByAccount"
    | "findUserIdByEmailIncludeSecondaryEmails"
    | "findUserByEmail"
    | "createAccount"
    | "createUserWithAccount"
  >;
  featureRepository: Pick<IFeatureRepository, "checkIfFeatureIsEnabledGlobally">;
}

export class OidcSignInService {
  constructor(private readonly deps: IOidcSignInServiceDeps) {}

  /**
   * Decides one OIDC login. A returning user is found only by the Account row for this provider
   * and this sub (#131 criterion 28). An email decides who a login is in one place only: the
   * auto-link of a first login (criterion 27a).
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
    if (existingUserId !== null) {
      return this.linkExistingUser(oidcProvider, { provider, providerAccountId }, address, existingUserId);
    }

    if (await this.isSignupDisabledSiteWide()) return this.reject("oidc-signup-not-allowed", provider);
    if (!oidcProvider.allowSignup || !isDomainAllowed(oidcProvider, address.domain)) {
      return this.reject("oidc-signup-not-allowed", provider);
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

  private async linkExistingUser(
    oidcProvider: OidcSignInProvider,
    accountKey: OidcAccountKeyDto,
    address: { email: string; domain: string },
    existingUserId: number
  ): Promise<OidcSignInResult> {
    const { provider } = accountKey;
    // Only the primary email can link. A secondary email can be an address that its user never proved.
    const candidate = await this.deps.signInRepository.findUserByEmail(address.email);
    // A different id means that two users hold the address, so the email does not name one user.
    if (
      !candidate ||
      candidate.id !== existingUserId ||
      !canAutoLink(oidcProvider, address.domain, candidate)
    ) {
      return this.reject("oidc-account-exists", provider);
    }
    // After the link conditions, so that only a login that could link learns the lock state.
    if (candidate.locked) return this.reject("user-account-locked", provider);

    const created = await this.deps.signInRepository.createAccount({
      ...accountKey,
      userId: candidate.id,
      email: address.email,
    });
    if (!created) {
      // Another request wrote this sub first. It is the same login twice only if the row is this user's.
      const winner = await this.deps.signInRepository.findUserByAccount(accountKey);
      if (winner?.id !== candidate.id) return this.reject("oidc-account-exists", provider);
    }

    log.info("OIDC login linked to an existing user", { provider, userId: candidate.id });
    return {
      allowed: true,
      user: {
        id: candidate.id,
        email: candidate.email,
        twoFactorEnabled: candidate.twoFactorEnabled,
        locked: candidate.locked,
      },
      isNewUser: false,
    };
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
