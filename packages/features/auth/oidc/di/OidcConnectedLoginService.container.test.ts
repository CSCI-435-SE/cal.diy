import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaClient } = vi.hoisted(() => ({
  prismaClient: {
    account: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    oidcProvider: { findMany: vi.fn() },
  },
}));

vi.mock("@calcom/prisma", () => ({
  default: prismaClient,
  prisma: prismaClient,
  readonlyPrisma: prismaClient,
}));

import { OidcConnectedLoginService } from "@calcom/features/auth/oidc/services/OidcConnectedLoginService";
import { getOidcConnectedLoginService } from "./OidcConnectedLoginService.container";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getOidcConnectedLoginService (#177)", () => {
  it("returns the same OidcConnectedLoginService on every call", () => {
    const first = getOidcConnectedLoginService();

    expect(first).toBeInstanceOf(OidcConnectedLoginService);
    expect(getOidcConnectedLoginService()).toBe(first);
  });

  it("wires both repositories to the container's Prisma client", async () => {
    prismaClient.account.findMany.mockResolvedValue([]);
    prismaClient.user.findUnique.mockResolvedValue({ identityProvider: "CAL", password: null });
    prismaClient.oidcProvider.findMany.mockResolvedValue([]);

    const result = await getOidcConnectedLoginService().list({ userId: 7, isImpersonated: false });

    expect(result).toEqual({ rows: [], available: [], readOnly: false });
    expect(prismaClient.account.findMany).toHaveBeenCalledTimes(1);
    expect(prismaClient.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaClient.oidcProvider.findMany).toHaveBeenCalledTimes(1);
  });
});
