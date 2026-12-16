import {
  BLOCK_CHECK_MS,
  createConnectedLoginFixtures,
  deferred,
  sleep,
  track,
} from "@calcom/features/auth/oidc/testing/connectedLoginFixtures";
import { prisma } from "@calcom/prisma";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  type OidcConnectedLoginLockedQueries,
  OidcLinkTakenError,
  PrismaOidcConnectedLoginRepository,
} from "./PrismaOidcConnectedLoginRepository";
import { PrismaOidcProviderRepository } from "./PrismaOidcProviderRepository";

const fixtures = createConnectedLoginFixtures(prisma, "it177-repo");
const repository = new PrismaOidcConnectedLoginRepository(prisma);
const providerRepository = new PrismaOidcProviderRepository(prisma);

/**
 * Runs `work` under the user lock and keeps the transaction open until `release` is called. This is
 * how a confirm or an unlink in progress looks to PostgreSQL.
 */
async function holdUserLock(
  userId: number,
  work: (queries: OidcConnectedLoginLockedQueries) => Promise<void> = async () => undefined
) {
  const reached = deferred();
  const release = deferred();
  const committed = repository.withUserLock(userId, async (queries) => {
    await work(queries);
    reached.resolve();
    await release.promise;
  });
  await reached.promise;
  return { release: release.resolve, committed };
}

afterEach(async () => {
  await fixtures.cleanup();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PrismaOidcConnectedLoginRepository against PostgreSQL (#177)", () => {
  it("makes a second lock on the same user wait until the first transaction ends", async () => {
    const userId = await fixtures.createUser();
    const first = await holdUserLock(userId);

    const second = track(repository.withUserLock(userId, async () => "second"));
    await sleep(BLOCK_CHECK_MS);
    expect(second.state.settled).toBe(false);

    first.release();
    await first.committed;
    await expect(second.tracked).resolves.toEqual({ result: "second" });
  });

  it("does not make a lock on another user wait", async () => {
    const userId = await fixtures.createUser();
    const otherUserId = await fixtures.createUser();
    const first = await holdUserLock(userId);

    await expect(repository.withUserLock(otherUserId, async () => "other")).resolves.toEqual({
      result: "other",
    });

    first.release();
    await first.committed;
  });

  it("makes an admin's disable wait for a transaction that read the provider FOR SHARE", async () => {
    const userId = await fixtures.createUser();
    const provider = await fixtures.createProvider({ enabled: true });
    const confirm = await holdUserLock(userId, async (queries) => {
      expect(await queries.findProviderEnabledForShare(provider.id)).toBe(true);
    });

    const disable = track(providerRepository.setEnabled(provider.id, false, 1));
    await sleep(BLOCK_CHECK_MS);
    expect(disable.state.settled).toBe(false);

    confirm.release();
    await confirm.committed;
    await expect(disable.tracked).resolves.toMatchObject({ enabled: false });
  });

  it("makes deleteWithAccounts wait for a link insert in progress, then deletes that link too (criterion 17)", async () => {
    const userId = await fixtures.createUser();
    const provider = await fixtures.createProvider({ enabled: true });
    const sub = fixtures.sub();
    const confirm = await holdUserLock(userId, async (queries) => {
      await queries.findProviderEnabledForShare(provider.id);
      await queries.createLink({
        userId,
        provider: provider.accountProvider,
        providerAccountId: sub,
        providerEmail: `${sub}@idp.example`,
      });
    });

    const removal = track(providerRepository.deleteWithAccounts(provider.id));
    await sleep(BLOCK_CHECK_MS);
    expect(removal.state.settled).toBe(false);

    confirm.release();
    await confirm.committed;
    await removal.tracked;

    expect(await fixtures.accountsAt(provider.accountProvider)).toEqual([]);
    expect(await prisma.oidcProvider.findUnique({ where: { id: provider.id } })).toBeNull();
  });

  it("reports a (provider, sub) that another user's transaction wrote first as OidcLinkTakenError", async () => {
    const firstUserId = await fixtures.createUser();
    const secondUserId = await fixtures.createUser();
    const provider = await fixtures.createProvider();
    const sub = fixtures.sub();
    const link = (userId: number) => ({
      userId,
      provider: provider.accountProvider,
      providerAccountId: sub,
      providerEmail: `${sub}@idp.example`,
    });
    const first = await holdUserLock(firstUserId, (queries) => queries.createLink(link(firstUserId)));

    const second = track(
      repository.withUserLock(secondUserId, (queries) => queries.createLink(link(secondUserId)))
    );
    await sleep(BLOCK_CHECK_MS);
    expect(second.state.settled).toBe(false);

    first.release();
    await first.committed;
    await expect(second.tracked).rejects.toBeInstanceOf(OidcLinkTakenError);
    expect(await fixtures.accountsAt(provider.accountProvider)).toEqual([{ userId: firstUserId }]);
  });

  it("deletes only the user's own oidc-* row", async () => {
    const userId = await fixtures.createUser();
    const otherUserId = await fixtures.createUser();
    const provider = await fixtures.createProvider();
    const own = await fixtures.createLink(userId, provider.accountProvider, fixtures.sub());
    const others = await fixtures.createLink(otherUserId, provider.accountProvider, fixtures.sub());

    const result = await repository.withUserLock(userId, async (queries) => [
      await queries.deleteLink(userId, others),
      await queries.deleteLink(userId, own),
      await queries.deleteLink(userId, own),
    ]);

    expect(result).toEqual({ result: [false, true, false] });
    expect(await fixtures.linksOf(userId)).toEqual([]);
    expect(await fixtures.linksOf(otherUserId)).toHaveLength(1);
  });

  it("stores a date on a new link", async () => {
    const userId = await fixtures.createUser();
    const provider = await fixtures.createProvider();
    const sub = fixtures.sub();
    await repository.withUserLock(userId, (queries) =>
      queries.createLink({
        userId,
        provider: provider.accountProvider,
        providerAccountId: sub,
        providerEmail: "a@b.co",
      })
    );

    const [link] = await repository.findLinksByUserId(userId);
    expect(link.createdAt).toBeInstanceOf(Date);
    expect(link.providerEmail).toBe("a@b.co");
  });
});
