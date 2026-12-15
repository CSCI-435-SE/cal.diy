import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaClient } = vi.hoisted(() => ({
  prismaClient: { oidcProvider: { findMany: vi.fn() } },
}));

vi.mock("@calcom/prisma", () => ({
  default: prismaClient,
  prisma: prismaClient,
  readonlyPrisma: prismaClient,
}));

import { OidcDiscoveryService } from "@calcom/features/auth/oidc/services/OidcDiscoveryService";
import { OidcProviderService } from "@calcom/features/auth/oidc/services/OidcProviderService";
import { getOidcProviderService } from "./OidcProviderService.container";

const ISSUER = "https://idp.example.com/realms/cal";

beforeEach(() => {
  vi.restoreAllMocks();
  prismaClient.oidcProvider.findMany.mockReset();
});

describe("getOidcProviderService", () => {
  it("returns the same OidcProviderService on every call", () => {
    const first = getOidcProviderService();

    expect(first).toBeInstanceOf(OidcProviderService);
    expect(getOidcProviderService()).toBe(first);
  });

  it("wires the provider repository to the container's Prisma client", async () => {
    prismaClient.oidcProvider.findMany.mockResolvedValue([]);

    const result = await getOidcProviderService().list();

    expect(prismaClient.oidcProvider.findMany).toHaveBeenCalledTimes(1);
    expect(result.providers).toEqual([]);
  });

  it("wires the discovery service", async () => {
    const testDiscovery = vi
      .spyOn(OidcDiscoveryService.prototype, "testDiscovery")
      .mockResolvedValue({ status: "unreachable" });

    await expect(getOidcProviderService().testDiscovery(ISSUER)).resolves.toEqual({ status: "unreachable" });
    expect(testDiscovery).toHaveBeenCalledWith(ISSUER);
  });
});
