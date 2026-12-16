import process from "node:process";
import { IS_GOOGLE_LOGIN_ENABLED } from "@calcom/features/auth/lib/googleLogin";
import { IS_OUTLOOK_LOGIN_ENABLED } from "@calcom/features/auth/lib/outlook";
import { OIDC_CONNECTED_LOGIN_ERRORS as ERRORS } from "@calcom/features/auth/oidc/lib/oidcConnectedLoginErrors";
import { decodeOidcLinkToken, encodeOidcLinkToken } from "@calcom/features/auth/oidc/lib/oidcLinkToken";
import {
  getOidcNextAuthProviderId,
  OIDC_PROVIDER_ID_PREFIX,
} from "@calcom/features/auth/oidc/lib/oidcProviderId";
import {
  OidcLinkTakenError,
  type PrismaOidcConnectedLoginRepository,
} from "@calcom/features/auth/oidc/repositories/PrismaOidcConnectedLoginRepository";
import type { PrismaOidcProviderRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcProviderRepository";
import type {
  OidcConfirmLinkResultDto,
  OidcConnectedLoginProviderState,
  OidcConnectedLoginRowDto,
  OidcConnectedLoginsDto,
  OidcLinkDto,
  OidcLinkPreviewDto,
  OidcLoginMethodsDto,
  OidcNewLinkDto,
  OidcSessionUserDto,
} from "@calcom/lib/dto/OidcConnectedLoginDto";
import type { OidcProviderSummaryDto } from "@calcom/lib/dto/OidcProviderDto";
import type { OidcAccountKeyDto } from "@calcom/lib/dto/OidcSignInDto";
import { emailSchema } from "@calcom/lib/emailSchema";
import { ErrorWithCode } from "@calcom/lib/errors";
import logger from "@calcom/lib/logger";

const log = logger.getSubLogger({ prefix: ["auth", "oidc", "OidcConnectedLoginService"] });

export const CONNECTED_LOGINS_PATH = "/settings/security/connected-logins";
export const CONFIRM_LINK_PATH = `${CONNECTED_LOGINS_PATH}/confirm`;
export const ALREADY_LINKED_NOTICE = "already-linked";

export interface OidcStartLinkInput extends OidcAccountKeyDto {
  session: OidcSessionUserDto;
  /** The claims of the verified ID token, as the provider sent them. */
  claims: Record<string, unknown>;
}

function readText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length > 0 ? text : null;
}

type ConfirmOutcome =
  | "linked"
  | "already-linked"
  | "provider-disabled"
  | "taken"
  | "provider-already-linked"
  | "user-not-found";

function providerState(provider: OidcProviderSummaryDto | undefined): OidcConnectedLoginProviderState {
  if (!provider) return "removed";
  return provider.enabled ? "enabled" : "disabled";
}

function errorPage(code: string): string {
  return `/auth/error?error=${code}`;
}

export interface IOidcConnectedLoginServiceDeps {
  connectedLoginRepository: Pick<
    PrismaOidcConnectedLoginRepository,
    "findLinksByUserId" | "findLoginMethodsByUserId" | "findOwnerUserId" | "withUserLock"
  >;
  providerRepository: Pick<PrismaOidcProviderRepository, "listSummaries">;
}

export interface OidcConnectedLoginServiceOptions {
  /** Whether Google login is offered on this instance, so a Google user can still sign in. */
  isGoogleLoginEnabled: boolean;
  /** Whether Microsoft login is offered on this instance, so an Azure AD user can still sign in. */
  isOutlookLoginEnabled: boolean;
  /** The key material of the link token. */
  linkTokenSecret: string | undefined;
}

const DEFAULT_OPTIONS: OidcConnectedLoginServiceOptions = {
  isGoogleLoginEnabled: IS_GOOGLE_LOGIN_ENABLED,
  isOutlookLoginEnabled: IS_OUTLOOK_LOGIN_ENABLED,
  linkTokenSecret: process.env.NEXTAUTH_SECRET,
};

type ProvidersByAccountProvider = Map<string, OidcProviderSummaryDto>;

/**
 * Lists, links and unlinks the OIDC logins of the signed-in user (#177). Every write runs under a lock
 * on the user's row and reads its checks after the lock, so the rules below also hold when two
 * requests of the same user run at the same time.
 */
export class OidcConnectedLoginService {
  private readonly options: OidcConnectedLoginServiceOptions;

  constructor(
    private readonly deps: IOidcConnectedLoginServiceDeps,
    options: Partial<OidcConnectedLoginServiceOptions> = {}
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  async list(session: OidcSessionUserDto): Promise<OidcConnectedLoginsDto> {
    const [links, methods, providers] = await Promise.all([
      this.deps.connectedLoginRepository.findLinksByUserId(session.userId),
      this.deps.connectedLoginRepository.findLoginMethodsByUserId(session.userId),
      this.deps.providerRepository.listSummaries(),
    ]);
    const providersById = indexProviders(providers);
    const linkedProviders = new Set(links.map((link) => link.provider));

    const rows = links
      .map((link) => this.toRow(link, links, methods, providersById))
      .sort(byProviderOrder(providers));
    const available = providers
      .filter((provider) => provider.enabled)
      .filter((provider) => !linkedProviders.has(getOidcNextAuthProviderId(provider.id)))
      .map((provider) => ({
        providerId: getOidcNextAuthProviderId(provider.id),
        displayName: provider.displayName,
      }));

    return { rows, available, readOnly: session.isImpersonated };
  }

  /**
   * Deletes one OIDC link of the signed-in user. Refused for an impersonated session before any row is
   * read, so the answer does not depend on whether the row exists (#177 criterion 20).
   */
  async unlink(session: OidcSessionUserDto, accountId: string): Promise<void> {
    if (session.isImpersonated) throw ErrorWithCode.Factory.Forbidden(ERRORS.notAllowed);

    const outcome = await this.deps.connectedLoginRepository.withUserLock(session.userId, async (queries) => {
      const links = await queries.findLinksByUserId(session.userId);
      const target = links.find((link) => link.accountId === accountId);
      if (!target) return "not-found" as const;

      const [methods, providers] = await Promise.all([
        queries.findLoginMethodsByUserId(session.userId),
        this.deps.providerRepository.listSummaries(),
      ]);
      if (!this.canUnlink(target, links, methods, indexProviders(providers))) return "last-method" as const;

      return (await queries.deleteLink(session.userId, accountId))
        ? ("deleted" as const)
        : ("not-found" as const);
    });

    if (!outcome || outcome.result === "not-found") throw ErrorWithCode.Factory.NotFound(ERRORS.notFound);
    if (outcome.result === "last-method") throw ErrorWithCode.Factory.BadRequest(ERRORS.lastMethod);
    log.info("OIDC login unlinked", { userId: session.userId });
  }

  /**
   * The link step: decides an OIDC callback that came with a session (#177 criteria 9–12). It writes
   * nothing and returns where to send the user: the confirm page with an encrypted token, the
   * Connected logins page when the identity is already this user's, or the error page.
   */
  async startLink({ session, provider, providerAccountId, claims }: OidcStartLinkInput): Promise<string> {
    if (session.isImpersonated) return this.rejectLink(ERRORS.notAllowed, provider);

    const providers = await this.deps.providerRepository.listSummaries();
    const oidcProvider = indexProviders(providers).get(provider);
    if (!oidcProvider?.enabled) return this.rejectLink("unknown-provider", provider);

    const email = readText(claims.email);
    if (!email) return this.rejectLink("missing-email", provider);
    // Only the boolean counts, as in OidcSignInService (#175, Decision 4).
    if (claims.email_verified !== true) return this.rejectLink("unverified-email", provider);
    // The stored provider email is shown to the user and compared on later logins (#176), so it must be
    // one plain address. It is checked as sent: a non-ASCII letter can lower-case to an ASCII one.
    if (!emailSchema.safeParse(email).success) return this.rejectLink("missing-email", provider);

    const owner = await this.deps.connectedLoginRepository.findOwnerUserId({ provider, providerAccountId });
    if (owner === session.userId) return `${CONNECTED_LOGINS_PATH}?notice=${ALREADY_LINKED_NOTICE}`;
    if (owner !== null) return this.rejectLink(ERRORS.alreadyLinked, provider);

    const links = await this.deps.connectedLoginRepository.findLinksByUserId(session.userId);
    if (links.some((link) => link.provider === provider)) {
      return this.rejectLink(ERRORS.providerAlreadyLinked, provider);
    }

    const token = await encodeOidcLinkToken(
      { userId: session.userId, provider, providerAccountId, providerEmail: email.toLowerCase() },
      this.tokenSecret()
    );
    return `${CONFIRM_LINK_PATH}?token=${encodeURIComponent(token)}`;
  }

  /** What the confirm page shows. Writes nothing. */
  async previewLink(session: OidcSessionUserDto, token: string): Promise<OidcLinkPreviewDto> {
    if (session.isImpersonated) throw ErrorWithCode.Factory.Forbidden(ERRORS.notAllowed);
    const pending = await this.readToken(session, token);
    const providers = await this.deps.providerRepository.listSummaries();
    const oidcProvider = indexProviders(providers).get(pending.provider);
    if (!oidcProvider?.enabled) throw ErrorWithCode.Factory.BadRequest(ERRORS.providerDisabled);
    return {
      providerId: pending.provider,
      displayName: oidcProvider.displayName,
      providerEmail: pending.providerEmail,
    };
  }

  /**
   * Writes the pending link after checking everything again under the user lock, with the provider
   * row share-locked so an admin's disable or delete waits for this transaction (#177 criteria 10,
   * 11, 13, 16 and 17).
   */
  async confirmLink(session: OidcSessionUserDto, token: string): Promise<OidcConfirmLinkResultDto> {
    if (session.isImpersonated) throw ErrorWithCode.Factory.Forbidden(ERRORS.notAllowed);
    const pending = await this.readToken(session, token);
    const key = { provider: pending.provider, providerAccountId: pending.providerAccountId };
    const providerId = pending.provider.slice(OIDC_PROVIDER_ID_PREFIX.length);

    const outcome = await this.writeLink(session.userId, providerId, {
      ...key,
      providerEmail: pending.providerEmail,
    });
    switch (outcome) {
      case "linked":
        log.info("OIDC login linked from settings", { provider: pending.provider, userId: session.userId });
        return { status: "linked" };
      case "already-linked":
        return { status: "already-linked" };
      case "provider-disabled":
        throw ErrorWithCode.Factory.BadRequest(ERRORS.providerDisabled);
      case "taken":
        throw ErrorWithCode.Factory.BadRequest(ERRORS.alreadyLinked);
      case "provider-already-linked":
        throw ErrorWithCode.Factory.BadRequest(ERRORS.providerAlreadyLinked);
      case "user-not-found":
        throw ErrorWithCode.Factory.BadRequest(ERRORS.invalidToken);
    }
  }

  private async writeLink(
    userId: number,
    providerId: string,
    link: Omit<OidcNewLinkDto, "userId">
  ): Promise<ConfirmOutcome> {
    const key = { provider: link.provider, providerAccountId: link.providerAccountId };
    try {
      const locked = await this.deps.connectedLoginRepository.withUserLock(
        userId,
        async (queries): Promise<ConfirmOutcome> => {
          if ((await queries.findProviderEnabledForShare(providerId)) !== true) return "provider-disabled";

          const owner = await queries.findOwnerUserId(key);
          if (owner === userId) return "already-linked";
          if (owner !== null) return "taken";

          const links = await queries.findLinksByUserId(userId);
          if (links.some((existing) => existing.provider === link.provider)) return "provider-already-linked";

          await queries.createLink({ userId, ...link });
          return "linked";
        }
      );
      return locked?.result ?? "user-not-found";
    } catch (error) {
      if (!(error instanceof OidcLinkTakenError)) throw error;
      // The unique violation ended the transaction. Whoever wrote the row first is read again here.
      const owner = await this.deps.connectedLoginRepository.findOwnerUserId(key);
      return owner === userId ? "already-linked" : "taken";
    }
  }

  // One message for an expired token, a broken one and another user's, so the answer reveals nothing.
  private async readToken(session: OidcSessionUserDto, token: string) {
    const pending = await decodeOidcLinkToken(token, this.tokenSecret());
    if (!pending || pending.userId !== session.userId) {
      throw ErrorWithCode.Factory.BadRequest(ERRORS.invalidToken);
    }
    return pending;
  }

  private tokenSecret(): string {
    const secret = this.options.linkTokenSecret;
    if (!secret) throw new Error("NEXTAUTH_SECRET is required to link an OIDC login");
    return secret;
  }

  // The log has the provider and the reason only. The email and the sub are personal data.
  private rejectLink(code: string, provider: string): string {
    log.warn("OIDC link rejected", { provider, error: code });
    return errorPage(code);
  }

  private toRow(
    link: OidcLinkDto,
    links: OidcLinkDto[],
    methods: OidcLoginMethodsDto | null,
    providersById: ProvidersByAccountProvider
  ): OidcConnectedLoginRowDto {
    const provider = providersById.get(link.provider);
    return {
      accountId: link.accountId,
      providerId: link.provider,
      displayName: provider?.displayName ?? null,
      state: providerState(provider),
      providerEmail: link.providerEmail,
      linkedAt: link.createdAt,
      canUnlink: this.canUnlink(link, links, methods, providersById),
    };
  }

  /**
   * The last-usable-method rule (#177 criterion 18): after the unlink, the user must still have a
   * password, another link to an enabled provider, or a Google or Microsoft login that this instance
   * offers. It applies to links of disabled and removed providers too, because a provider that is
   * enabled again makes its link the user's way back in.
   */
  private canUnlink(
    target: OidcLinkDto,
    links: OidcLinkDto[],
    methods: OidcLoginMethodsDto | null,
    providersById: ProvidersByAccountProvider
  ): boolean {
    if (!methods) return false;
    if (methods.hasPassword) return true;
    if (methods.identityProvider === "GOOGLE" && this.options.isGoogleLoginEnabled) return true;
    if (methods.identityProvider === "AZUREAD" && this.options.isOutlookLoginEnabled) return true;
    return links.some(
      (link) => link.accountId !== target.accountId && providersById.get(link.provider)?.enabled === true
    );
  }
}

function indexProviders(providers: OidcProviderSummaryDto[]): ProvidersByAccountProvider {
  return new Map(providers.map((provider) => [getOidcNextAuthProviderId(provider.id), provider]));
}

// Rows follow the admin's order of the providers, as the login page does. Links of removed providers
// come last.
function byProviderOrder(providers: OidcProviderSummaryDto[]) {
  const rank = new Map(providers.map((provider, index) => [getOidcNextAuthProviderId(provider.id), index]));
  return (a: OidcConnectedLoginRowDto, b: OidcConnectedLoginRowDto) =>
    (rank.get(a.providerId) ?? providers.length) - (rank.get(b.providerId) ?? providers.length);
}
