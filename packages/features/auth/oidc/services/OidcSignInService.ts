import process from "node:process";
import { getOidcNextAuthProviderId } from "@calcom/features/auth/oidc/lib/oidcProviderId";
import type { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import { createOrUpdateMemberships } from "@calcom/features/auth/signup/utils/createOrUpdateMemberships";
import type { IFeatureRepository } from "@calcom/features/flags/repositories/PrismaFeatureRepository";
import type { OidcProviderPublicDto } from "@calcom/lib/dto/OidcProviderDto";
import type {
  OidcAccountKeyDto,
  OidcEmailChangeNoticeDto,
  OidcLinkCandidateDto,
  OidcLinkedUserDto,
} from "@calcom/lib/dto/OidcSignInDto";
import { emailSchema } from "@calcom/lib/emailSchema";
import logger from "@calcom/lib/logger";
import { randomString } from "@calcom/lib/random";
import slugify from "@calcom/lib/slugify";

const log = logger.getSubLogger({ prefix: ["auth", "oidc", "OidcSignInService"] });

const DISABLE_SIGNUP_FEATURE = "disable-signup";
const USERNAME_SUFFIX_LENGTH = 6;
const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;
const EMAIL_CHANGE_NOTICE_KEY = "oidcEmailChangeNotice";
const MAX_NOTICE_EMAIL_LENGTH = 254;

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

interface OidcEmailAddress {
  email: string;
  localPart: string;
  domain: string;
  /** False when the claim, before it was lower-cased, had a character outside printable ASCII. */
  isAscii: boolean;
}

function readEmail(claims: Record<string, unknown>): OidcEmailAddress | null {
  const claim = readText(claims.email);
  if (!claim) return null;
  const email = claim.toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  return {
    email,
    localPart: email.slice(0, at),
    domain: email.slice(at + 1),
    isAscii: PRINTABLE_ASCII.test(claim),
  };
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
function canAutoLink(
  provider: OidcSignInProvider,
  address: OidcEmailAddress,
  candidate: OidcLinkCandidateDto
): boolean {
  // Lower-casing maps some non-ASCII letters to ASCII ones (the Kelvin sign becomes "k"), so a
  // claim with such a letter could equal the stored email of another person.
  if (!address.isAscii) return false;
  const ownedDomains = provider.ownedDomains ?? [];
  if (!ownedDomains.some((owned) => owned.trim().toLowerCase() === address.domain)) return false;
  // Only the plain role links, so that a role added later does not link by default.
  if (candidate.role !== "USER") return false;
  // A user that already has an OIDC login does not get a second one by email. At the same provider
  // it would give the account to a person who received a reused address. At another provider it
  // would link to an account whose email only that provider vouched for.
  if (candidate.hasOidcAccount) return false;
  // An account whose own email was never verified can belong to a person who registered with the
  // address of somebody else and still knows the password (#176, question 5).
  return candidate.emailVerified;
}

/**
 * An invited row as the sign-up code knows it: no password, no verified email and no username
 * (#131 criterion 29). When sign-up is off this is the only gate to the row, so the other
 * conditions reject every row that shows a sign of use.
 */
function isInvited(address: OidcEmailAddress, candidate: OidcLinkCandidateDto): boolean {
  // The same reason as in canAutoLink: a lower-cased claim can equal the email of another person.
  if (!address.isAscii) return false;
  if (candidate.role !== "USER") return false;
  if (candidate.hasOidcAccount || candidate.twoFactorEnabled) return false;
  return !candidate.hasPassword && !candidate.emailVerified && !candidate.hasUsername;
}

function readName(claims: Record<string, unknown>, address: OidcEmailAddress): string {
  return readText(claims.name) ?? readText(claims.preferred_username) ?? address.localPart;
}

function buildUsername(name: string): string {
  return `${slugify(name)}-${randomString(USERNAME_SUFFIX_LENGTH).toLowerCase()}`;
}

function isSameNotice(stored: unknown, notice: OidcEmailChangeNoticeDto): boolean {
  if (stored === null || typeof stored !== "object") return false;
  const { providerName, newEmail } = stored as Record<string, unknown>;
  return providerName === notice.providerName && newEmail === notice.newEmail;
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
    | "findUserIdBySecondaryEmail"
    | "findUserIdByEmailIgnoreCaseIncludeSecondaryEmails"
    | "updateVerifiedEmail"
    | "findMetadataById"
    | "updateMetadata"
    | "findTeamByIdAndMemberUserId"
    | "acceptInviteWithAccount"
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
    if (linkedUser) {
      const user = await this.followEmailChange(oidcProvider, linkedUser, address);
      return { allowed: true, user, isNewUser: false };
    }

    const existingUserId = await this.deps.signInRepository.findUserIdByEmailIncludeSecondaryEmails(
      address.email
    );
    if (existingUserId !== null) {
      return this.linkExistingUser(oidcProvider, { provider, providerAccountId }, address, claims);
    }

    if (await this.isSignupDisabledSiteWide()) return this.reject("oidc-signup-not-allowed", provider);
    if (!oidcProvider.allowSignup || !isDomainAllowed(oidcProvider, address.domain)) {
      return this.reject("oidc-signup-not-allowed", provider);
    }

    const name = readName(claims, address);
    const newUser = await this.deps.signInRepository.createUserWithAccount({
      provider,
      providerAccountId,
      email: address.email,
      name,
      username: buildUsername(name),
    });
    // Another request took the email or this sub between the lookups and the write.
    if (!newUser) return this.reject("oidc-account-exists", provider);

    return { allowed: true, user: newUser, isNewUser: true };
  }

  private async linkExistingUser(
    oidcProvider: OidcSignInProvider,
    accountKey: OidcAccountKeyDto,
    address: OidcEmailAddress,
    claims: Record<string, unknown>
  ): Promise<OidcSignInResult> {
    const { provider } = accountKey;
    // Only the primary email can link. A secondary email can be an address that its user never proved.
    const candidate = await this.deps.signInRepository.findUserByEmail(address.email);
    if (!candidate) return this.reject("oidc-account-exists", provider);
    // An invite needs no owned domain, because the admin or the team chose that exact email.
    const invited = isInvited(address, candidate);
    if (!invited && !canAutoLink(oidcProvider, address, candidate)) {
      return this.reject("oidc-account-exists", provider);
    }
    // A secondary email row with the address means that the email does not name one user.
    const secondaryEmailUserId = await this.deps.signInRepository.findUserIdBySecondaryEmail(address.email);
    if (secondaryEmailUserId !== null) return this.reject("oidc-account-exists", provider);
    // After the link conditions, so that only a login that could link learns the lock state.
    if (candidate.locked) return this.reject("user-account-locked", provider);
    if (invited) return this.acceptInvite(accountKey, address, candidate, claims);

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

  /**
   * A verified login with the invited email accepts the invite (#131 criterion 29, course staff
   * Q8). The sign-up rules do not apply. No second user is created.
   */
  private async acceptInvite(
    accountKey: OidcAccountKeyDto,
    address: OidcEmailAddress,
    candidate: OidcLinkCandidateDto,
    claims: Record<string, unknown>
  ): Promise<OidcSignInResult> {
    const { provider } = accountKey;
    const name = readName(claims, address);
    const accepted = await this.deps.signInRepository.acceptInviteWithAccount({
      ...accountKey,
      userId: candidate.id,
      email: address.email,
      name,
      username: buildUsername(name),
    });
    if (!accepted) {
      // The row changed or this sub was written since the lookup. It is the same login twice only
      // if the Account row is this user's.
      const winner = await this.deps.signInRepository.findUserByAccount(accountKey);
      if (winner?.id !== candidate.id) return this.reject("oidc-account-exists", provider);
    }
    if (accepted && candidate.invitedTo !== null) {
      await this.joinInvitedTeam(candidate.id, candidate.invitedTo, provider);
    }

    log.info("OIDC login accepted an invite", { provider, userId: candidate.id });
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

  private async joinInvitedTeam(userId: number, teamId: number, provider: string): Promise<void> {
    try {
      // invitedTo stays on the user after an invite is withdrawn. Only a team that still has a
      // membership row for the user is joined, so the login never creates a membership.
      const team = await this.deps.signInRepository.findTeamByIdAndMemberUserId(teamId, userId);
      if (!team) return;
      await createOrUpdateMemberships({ user: { id: userId }, team });
    } catch (error) {
      // The user is accepted and can accept the pending membership on the Teams page.
      log.warn("OIDC invite: the team membership was not accepted", {
        provider,
        userId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  }

  /**
   * The email of a returning user follows the provider (#131 criterion 31). The user is already
   * known by the Account row, so the email decides nothing about who the login is. An email that
   * Cal.diy cannot use never stops the login: the user keeps the old email and gets a notice.
   */
  private async followEmailChange(
    oidcProvider: OidcSignInProvider,
    linkedUser: OidcLinkedUserDto,
    address: OidcEmailAddress
  ): Promise<OidcLinkedUserDto> {
    if (linkedUser.email.toLowerCase() === address.email) return linkedUser;

    const provider = getOidcNextAuthProviderId(oidcProvider.id);
    if (await this.useNewEmail(oidcProvider, linkedUser, address)) {
      log.info("OIDC login changed the email of the user", { provider, userId: linkedUser.id });
      await this.setEmailChangeNotice(linkedUser.id, provider, null);
      return { ...linkedUser, email: address.email };
    }

    await this.setEmailChangeNotice(linkedUser.id, provider, {
      providerName: oidcProvider.displayName,
      newEmail: address.email.slice(0, MAX_NOTICE_EMAIL_LENGTH),
      date: new Date().toISOString(),
    });
    return linkedUser;
  }

  private async useNewEmail(
    oidcProvider: OidcSignInProvider,
    linkedUser: OidcLinkedUserDto,
    address: OidcEmailAddress
  ): Promise<boolean> {
    // The TOTP step comes after this service. A party with the provider login and without the
    // second factor must not be able to move the address that gets the reset links of the user.
    if (linkedUser.twoFactorEnabled) return false;
    // The stored email becomes a mail recipient. "a@b.com,c@d.com" has one last "@" and would be
    // read as two recipients. The lower-cased form of a non-ASCII claim is an address that the
    // provider never sent.
    if (!address.isAscii || !emailSchema.safeParse(address.email).success) return false;
    if (!isDomainAllowed(oidcProvider, address.domain)) return false;
    // A secondary email of the user counts as taken too: a swap is a choice for the user to make in
    // Settings (#176, question 8).
    const holderId = await this.deps.signInRepository.findUserIdByEmailIgnoreCaseIncludeSecondaryEmails(
      address.email
    );
    if (holderId !== null) return false;
    return this.deps.signInRepository.updateVerifiedEmail(linkedUser.id, address.email);
  }

  /**
   * Stores the notice, or removes it when `notice` is null. A stored notice for the same new email
   * keeps its date. The notice is not worth a failed login, so an error is only logged.
   */
  private async setEmailChangeNotice(
    userId: number,
    provider: string,
    notice: OidcEmailChangeNoticeDto | null
  ): Promise<void> {
    try {
      const metadata = await this.deps.signInRepository.findMetadataById(userId);
      if (metadata === null) return;
      const { [EMAIL_CHANGE_NOTICE_KEY]: stored, ...rest } = metadata;
      if (notice === null) {
        if (stored !== undefined) await this.deps.signInRepository.updateMetadata(userId, rest);
        return;
      }
      if (isSameNotice(stored, notice)) return;
      await this.deps.signInRepository.updateMetadata(userId, {
        ...rest,
        [EMAIL_CHANGE_NOTICE_KEY]: { ...notice },
      });
    } catch (error) {
      log.warn("OIDC email change notice was not saved", {
        provider,
        userId,
        error: error instanceof Error ? error.name : "unknown",
      });
    }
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
