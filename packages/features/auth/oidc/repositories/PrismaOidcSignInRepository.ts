import type {
  OidcAccountKeyDto,
  OidcAccountLinkDto,
  OidcInviteAcceptDto,
  OidcLinkCandidateDto,
  OidcLinkedUserDto,
  OidcNewUserDto,
  OidcUserMetadataDto,
} from "@calcom/lib/dto/OidcSignInDto";
import type { PrismaClient } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { CreationSource, IdentityProvider, UserPermissionRole } from "@calcom/prisma/enums";

const linkedUserSelect = {
  id: true,
  email: true,
  twoFactorEnabled: true,
  locked: true,
} satisfies Prisma.UserSelect;

const OIDC_ACCOUNT_PROVIDER_PREFIX = "oidc-";

export class PrismaOidcSignInRepository {
  constructor(private prismaClient: PrismaClient) {}

  // The Account row is the only way to an OIDC user. A lookup on User.identityProviderId would let
  // a second provider match the first provider's user by sending the same sub (#131 criterion 28).
  async findUserByAccount({
    provider,
    providerAccountId,
  }: OidcAccountKeyDto): Promise<OidcLinkedUserDto | null> {
    const account = await this.prismaClient.account.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } },
      select: { user: { select: linkedUserSelect } },
    });
    return account?.user ?? null;
  }

  async findUserIdByEmailIncludeSecondaryEmails(email: string): Promise<number | null> {
    const user = await this.prismaClient.user.findFirst({
      where: { OR: [{ email }, { secondaryEmails: { some: { email } } }] },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  async findUserByEmail(email: string): Promise<OidcLinkCandidateDto | null> {
    const user = await this.prismaClient.user.findUnique({
      where: { email },
      select: {
        ...linkedUserSelect,
        role: true,
        emailVerified: true,
        username: true,
        invitedTo: true,
        identityProvider: true,
        _count: { select: { accounts: true } },
        // Only whether a password row exists. The hash is never read.
        password: { select: { userId: true } },
        accounts: {
          where: { provider: { startsWith: OIDC_ACCOUNT_PROVIDER_PREFIX } },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!user) return null;
    return {
      id: user.id,
      email: user.email,
      twoFactorEnabled: user.twoFactorEnabled,
      locked: user.locked,
      role: user.role,
      emailVerified: user.emailVerified !== null,
      hasOidcAccount: user.accounts.length > 0,
      hasAccount: user._count.accounts > 0,
      identityProvider: user.identityProvider,
      hasPassword: user.password !== null,
      hasUsername: user.username !== null,
      invitedTo: user.invitedTo,
    };
  }

  /**
   * Returns false when the user is no longer an invited row, or when the username or the
   * (provider, sub) pair is already taken.
   */
  async acceptInviteWithAccount(data: OidcInviteAcceptDto): Promise<boolean> {
    // The filter repeats the invited state, because the lookup and this write are two statements.
    // A row that was completed or changed since the lookup is not written.
    const acceptUser = this.prismaClient.user.update({
      where: {
        id: data.userId,
        email: data.email,
        emailVerified: null,
        username: null,
        invitedTo: data.invitedTo,
        identityProvider: IdentityProvider.CAL,
        role: UserPermissionRole.USER,
        twoFactorEnabled: false,
        locked: false,
        password: { is: null },
        accounts: { none: {} },
      },
      data: {
        emailVerified: new Date(),
        name: data.name,
        username: data.username,
        accounts: {
          create: {
            type: "oauth",
            provider: data.provider,
            providerAccountId: data.providerAccountId,
            providerEmail: data.email,
          },
        },
      },
      select: { id: true },
    });
    // invitedTo stays on the user after an invite is withdrawn. Only a membership row that is still
    // pending is accepted, so the login never creates a membership or a profile.
    const acceptMembership =
      data.invitedTo === null
        ? []
        : [
            this.prismaClient.membership.updateMany({
              where: { userId: data.userId, teamId: data.invitedTo, accepted: false },
              data: { accepted: true },
            }),
          ];
    // The sign-up handler would set a password on this user for a holder of the old invite link.
    const deleteInviteTokens = this.prismaClient.verificationToken.deleteMany({
      where: { identifier: data.email, teamId: { not: null } },
    });
    try {
      await this.prismaClient.$transaction([acceptUser, ...acceptMembership, deleteInviteTokens]);
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2002" || error.code === "P2025")
      ) {
        return false;
      }
      throw error;
    }
  }

  async findUserIdBySecondaryEmail(email: string): Promise<number | null> {
    const secondaryEmail = await this.prismaClient.secondaryEmail.findUnique({
      where: { email },
      select: { userId: true },
    });
    return secondaryEmail?.userId ?? null;
  }

  // The unique keys on the two email columns compare case, so a row saved with capital letters is
  // found only here. Prisma can read "_" and "%" in the value as wildcards. That can only find a
  // row too many, and a caller treats a found row as "the email is taken".
  async findUserIdByEmailIgnoreCaseIncludeSecondaryEmails(email: string): Promise<number | null> {
    const user = await this.prismaClient.user.findFirst({
      where: {
        OR: [
          { email: { equals: email, mode: "insensitive" } },
          { secondaryEmails: { some: { email: { equals: email, mode: "insensitive" } } } },
        ],
      },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  /**
   * Sets the email and marks it verified. Returns false when another user already has the email
   * as primary email.
   */
  async updateVerifiedEmail(userId: number, email: string): Promise<boolean> {
    try {
      await this.prismaClient.user.update({
        where: { id: userId },
        data: { email, emailVerified: new Date() },
        select: { id: true },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  }

  /**
   * Returns null when the user does not exist, and an empty object when the stored value is not a
   * JSON object.
   */
  async findMetadataById(userId: number): Promise<OidcUserMetadataDto | null> {
    const user = await this.prismaClient.user.findUnique({
      where: { id: userId },
      select: { metadata: true },
    });
    if (!user) return null;
    const { metadata } = user;
    if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) return {};
    return metadata as OidcUserMetadataDto;
  }

  async updateMetadata(userId: number, metadata: OidcUserMetadataDto): Promise<void> {
    await this.prismaClient.user.update({
      where: { id: userId },
      data: { metadata },
      select: { id: true },
    });
  }

  /**
   * Returns false when the (provider, sub) pair already has an Account row.
   */
  async createAccount(data: OidcAccountLinkDto): Promise<boolean> {
    try {
      await this.prismaClient.account.create({
        data: {
          userId: data.userId,
          type: "oauth",
          provider: data.provider,
          providerAccountId: data.providerAccountId,
          providerEmail: data.email,
        },
        select: { id: true },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  }

  /**
   * Returns null when the email, the username or the (provider, sub) pair is already taken.
   */
  async createUserWithAccount(data: OidcNewUserDto): Promise<OidcLinkedUserDto | null> {
    try {
      // A nested write is one transaction. A user saved without its Account row would own the
      // email, and next-auth would then refuse that person's next login (ADR-005, rule 4).
      return await this.prismaClient.user.create({
        data: {
          email: data.email,
          emailVerified: new Date(),
          name: data.name,
          username: data.username,
          identityProvider: IdentityProvider.OIDC,
          // Stays empty: the sub is on the Account row, where it is unique for each provider.
          identityProviderId: null,
          creationSource: CreationSource.WEBAPP,
          accounts: {
            create: {
              type: "oauth",
              provider: data.provider,
              providerAccountId: data.providerAccountId,
              providerEmail: data.email,
            },
          },
        },
        select: linkedUserSelect,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return null;
      }
      throw error;
    }
  }
}
