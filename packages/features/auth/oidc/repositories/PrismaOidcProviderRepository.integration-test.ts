import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import { prisma } from "@calcom/prisma";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { getOidcAccountProviderId, PrismaOidcProviderRepository } from "./PrismaOidcProviderRepository";

// Every row this file writes carries this prefix, so cleanup can never touch other data.
const RUN = `it152-${Date.now()}`;
const OLD_ISSUER = `https://${RUN}.example.com/realms/old`;
const NEW_ISSUER = `https://${RUN}.example.com/realms/new`;
const CIPHERTEXT = `${RUN}:ciphertext-of-the-client-secret`;
const ADMIN_ID = 42;
// Long enough for a blocked statement to have run if nothing blocked it.
const BLOCK_CHECK_MS = 750;

const repository = new PrismaOidcProviderRepository(prisma);
const createdUserIds: number[] = [];

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function createProvider(overrides: { enabled?: boolean; clientId?: string } = {}) {
  return prisma.oidcProvider.create({
    data: {
      displayName: "Integration test provider",
      issuer: OLD_ISSUER,
      clientId: overrides.clientId ?? `${RUN}-${Math.random().toString(36).slice(2)}`,
      clientSecretEncrypted: CIPHERTEXT,
      enabled: overrides.enabled ?? false,
    },
    select: { id: true, issuer: true, clientId: true },
  });
}

/**
 * Starts a transaction that locks the provider row the way the guarded writes do, applies `change`,
 * and keeps the lock until `release` is called. This is how another admin's write looks to Postgres
 * while it is in progress.
 */
async function holdRowLock(id: string, change: { issuer?: string; enabled?: boolean }) {
  const locked = deferred();
  const release = deferred();
  const committed = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "OidcProvider" WHERE id = ${id} FOR UPDATE`;
      await tx.oidcProvider.update({ where: { id }, data: change });
      locked.resolve();
      await release.promise;
    },
    { timeout: 20_000 }
  );
  await locked.promise;
  return { release: release.resolve, committed };
}

function track<T>(promise: Promise<T>) {
  const state = { settled: false };
  const tracked = promise.finally(() => {
    state.settled = true;
  });
  return { state, tracked };
}

async function readState(id: string) {
  return prisma.oidcProvider.findUniqueOrThrow({ where: { id }, select: { enabled: true, issuer: true } });
}

afterEach(async () => {
  await prisma.account.deleteMany({ where: { providerAccountId: { startsWith: RUN } } });
  await prisma.oidcProvider.deleteMany({ where: { issuer: { contains: RUN } } });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("PrismaOidcProviderRepository against PostgreSQL (#152)", () => {
  describe("issuer guard row lock", () => {
    it("makes an enable wait for an issuer change in progress, then refuses it because the issuer changed", async () => {
      const { id } = await createProvider({ enabled: false });
      const otherAdmin = await holdRowLock(id, { issuer: NEW_ISSUER });

      const enable = track(repository.setEnabledIfIssuerUnchanged(id, OLD_ISSUER, true, ADMIN_ID));
      await sleep(BLOCK_CHECK_MS);
      expect(enable.state.settled).toBe(false);

      otherAdmin.release();
      await otherAdmin.committed;

      await expect(enable.tracked).resolves.toBeNull();
      await expect(readState(id)).resolves.toEqual({ enabled: false, issuer: NEW_ISSUER });
    });

    it("makes an issuer change wait for an enable in progress, then refuses it because the provider is now enabled", async () => {
      const { id } = await createProvider({ enabled: false });
      const otherAdmin = await holdRowLock(id, { enabled: true });

      const update = track(
        repository.updateIfUnchanged(
          id,
          { enabled: false, issuer: OLD_ISSUER },
          { issuer: NEW_ISSUER, updatedById: ADMIN_ID }
        )
      );
      await sleep(BLOCK_CHECK_MS);
      expect(update.state.settled).toBe(false);

      otherAdmin.release();
      await otherAdmin.committed;

      await expect(update.tracked).resolves.toBeNull();
      await expect(readState(id)).resolves.toEqual({ enabled: true, issuer: OLD_ISSUER });
    });

    it("applies a guarded change when nothing changed, and returns no secret", async () => {
      const { id } = await createProvider({ enabled: false });

      const updated = await repository.updateIfUnchanged(
        id,
        { enabled: false, issuer: OLD_ISSUER },
        { issuer: NEW_ISSUER, updatedById: ADMIN_ID }
      );

      expect(updated).toMatchObject({ id, issuer: NEW_ISSUER, enabled: false });
      expect(updated).not.toHaveProperty("clientSecretEncrypted");
      const row = await prisma.oidcProvider.findUniqueOrThrow({
        where: { id },
        select: { updatedById: true },
      });
      expect(row.updatedById).toBe(ADMIN_ID);
    });

    it("throws NotFound with its key for a provider that does not exist", async () => {
      const error = await repository
        .setEnabledIfIssuerUnchanged(`${RUN}-missing`, OLD_ISSUER, true, ADMIN_ID)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.NotFound);
      expect((error as ErrorWithCode).message).toBe(KEYS.notFound);
    });
  });

  describe("unique issuer and client ID index", () => {
    it.each([
      [
        "create",
        async (taken: { issuer: string; clientId: string }) =>
          repository.create({
            displayName: "Duplicate",
            issuer: taken.issuer,
            clientId: taken.clientId,
            clientSecretEncrypted: CIPHERTEXT,
          }),
      ],
      [
        "update",
        async (taken: { clientId: string }) => {
          const other = await createProvider();
          return repository.update(other.id, { clientId: taken.clientId, clientSecretEncrypted: CIPHERTEXT });
        },
      ],
      [
        "guarded update",
        async (taken: { issuer: string; clientId: string }) => {
          const other = await prisma.oidcProvider.create({
            data: {
              displayName: "Other",
              issuer: NEW_ISSUER,
              clientId: taken.clientId,
              clientSecretEncrypted: CIPHERTEXT,
            },
            select: { id: true },
          });
          return repository.updateIfUnchanged(
            other.id,
            { enabled: false, issuer: NEW_ISSUER },
            { issuer: taken.issuer, clientSecretEncrypted: CIPHERTEXT }
          );
        },
      ],
    ] as const)("rejects a duplicate on %s with the duplicate key and none of the Prisma error", async (_, write) => {
      const taken = await createProvider();

      const error = await write(taken).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ErrorWithCode);
      expect((error as ErrorWithCode).code).toBe(ErrorCode.BadRequest);
      expect((error as ErrorWithCode).message).toBe(KEYS.duplicateIssuerAndClientId);
      expect((error as ErrorWithCode).message).not.toContain(CIPHERTEXT);
    });

    it("allows the same issuer with a different client ID", async () => {
      await createProvider({ clientId: `${RUN}-a` });

      await expect(createProvider({ clientId: `${RUN}-b` })).resolves.toMatchObject({ issuer: OLD_ISSUER });
    });
  });

  describe("list", () => {
    it("returns providers by position, then by creation time, as the admin page shows them", async () => {
      const rows = [
        { name: "second", position: 1, createdAt: new Date("2026-01-01T00:00:00Z") },
        { name: "third", position: 1, createdAt: new Date("2026-01-02T00:00:00Z") },
        { name: "first", position: 0, createdAt: new Date("2026-01-03T00:00:00Z") },
      ];
      for (const row of rows) {
        await prisma.oidcProvider.create({
          data: {
            displayName: row.name,
            issuer: OLD_ISSUER,
            clientId: `${RUN}-${row.name}`,
            clientSecretEncrypted: CIPHERTEXT,
            position: row.position,
            createdAt: row.createdAt,
          },
        });
      }

      const listed = (await repository.list()).filter((provider) => provider.issuer === OLD_ISSUER);

      expect(listed.map((provider) => provider.displayName)).toEqual(["first", "second", "third"]);
      for (const provider of listed) expect(provider).not.toHaveProperty("clientSecretEncrypted");
    });
  });

  describe("disable", () => {
    it("keeps the configuration, the secret and the linked accounts, and records the admin", async () => {
      const { id } = await createProvider({ enabled: true });
      const configuration = {
        displayName: true,
        issuer: true,
        clientId: true,
        clientSecretEncrypted: true,
        scopes: true,
        allowSignup: true,
        allowedDomains: true,
        position: true,
      } as const;
      const before = await prisma.oidcProvider.findUniqueOrThrow({ where: { id }, select: configuration });
      const user = await prisma.user.create({
        data: { email: `${RUN}-disable@example.com`, username: `${RUN}-disable` },
        select: { id: true },
      });
      createdUserIds.push(user.id);
      await prisma.account.create({
        data: {
          userId: user.id,
          type: "oauth",
          provider: getOidcAccountProviderId(id),
          providerAccountId: `${RUN}-disable`,
        },
      });

      const disabled = await repository.setEnabled(id, false, ADMIN_ID);

      expect(disabled.enabled).toBe(false);
      expect(disabled).not.toHaveProperty("clientSecretEncrypted");
      await expect(
        prisma.oidcProvider.findUniqueOrThrow({ where: { id }, select: configuration })
      ).resolves.toEqual(before);
      await expect(
        prisma.oidcProvider.findUniqueOrThrow({ where: { id }, select: { updatedById: true } })
      ).resolves.toEqual({ updatedById: ADMIN_ID });
      await expect(
        prisma.account.count({ where: { provider: getOidcAccountProviderId(id), userId: user.id } })
      ).resolves.toBe(1);
    });
  });

  describe("guarded delete", () => {
    it("refuses an enabled provider and keeps it", async () => {
      const { id } = await createProvider({ enabled: true });

      await expect(repository.deleteIfDisabledAndUnlinked(id)).resolves.toEqual({
        deleted: false,
        reason: "enabled",
      });
      await expect(readState(id)).resolves.toMatchObject({ enabled: true });
    });

    it("counts a user with two linked accounts once, refuses the delete, and deletes once the links are gone", async () => {
      const { id } = await createProvider({ enabled: false });
      const user = await prisma.user.create({
        data: { email: `${RUN}@example.com`, username: RUN },
        select: { id: true },
      });
      createdUserIds.push(user.id);
      for (const suffix of ["a", "b"]) {
        await prisma.account.create({
          data: {
            userId: user.id,
            type: "oauth",
            provider: getOidcAccountProviderId(id),
            providerAccountId: `${RUN}-${suffix}`,
          },
        });
      }

      await expect(repository.deleteIfDisabledAndUnlinked(id)).resolves.toEqual({
        deleted: false,
        reason: "linked_users",
        linkedUserCount: 1,
      });

      await prisma.account.deleteMany({ where: { providerAccountId: { startsWith: RUN } } });
      await expect(repository.deleteIfDisabledAndUnlinked(id)).resolves.toEqual({ deleted: true });
      await expect(prisma.oidcProvider.findUnique({ where: { id } })).resolves.toBeNull();
    });
  });
});
