import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), silly: vi.fn() };
  return {
    log: { ...log, getSubLogger: () => log },
    getUserSession: vi.fn(),
    service: { list: vi.fn(), unlink: vi.fn(), previewLink: vi.fn(), confirmLink: vi.fn() },
  };
});

vi.mock("@calcom/features/auth/lib/userFromSessionUtils", () => ({ getUserSession: mocks.getUserSession }));
vi.mock("@sentry/nextjs", () => ({ setUser: vi.fn(), captureException: vi.fn() }));
vi.mock("@calcom/lib/logger", () => ({ default: mocks.log }));
vi.mock("@calcom/features/auth/oidc/di/OidcConnectedLoginService.container", () => ({
  getOidcConnectedLoginService: () => mocks.service,
}));

import { ErrorWithCode } from "@calcom/lib/errors";
import type { inferRouterContext } from "@trpc/server";
import { TRPCError } from "@trpc/server";
import { createCallerFactory } from "../../../trpc";
import { connectedLoginsRouter } from "./_router";

const USER_ID = 7;
const createCaller = createCallerFactory(connectedLoginsRouter);
const CONTEXT = { locale: "en" } as unknown as inferRouterContext<typeof connectedLoginsRouter>;
const caller = () => createCaller(CONTEXT);

function signIn(impersonatedBy?: { id: number }) {
  mocks.getUserSession.mockResolvedValue({
    user: { id: USER_ID, role: "USER" },
    session: { user: { id: USER_ID, ...(impersonatedBy ? { impersonatedBy } : {}) } },
  });
}

async function trpcErrorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(TRPCError);
  return error as TRPCError;
}

beforeEach(() => {
  vi.clearAllMocks();
  signIn();
  mocks.service.list.mockResolvedValue({ rows: [], available: [], readOnly: false });
  mocks.service.unlink.mockResolvedValue(undefined);
  mocks.service.previewLink.mockResolvedValue({
    providerId: "oidc-kc",
    displayName: "Keycloak",
    providerEmail: "a@b.co",
  });
  mocks.service.confirmLink.mockResolvedValue({ status: "linked" });
});

describe("viewer.connectedLogins (#177)", () => {
  it("requires a signed-in user for every procedure", async () => {
    mocks.getUserSession.mockResolvedValue({ user: null, session: null });

    for (const call of [
      () => caller().list(),
      () => caller().unlink({ accountId: "acc_1" }),
      () => caller().previewLink({ token: "t" }),
      () => caller().confirmLink({ token: "t" }),
    ]) {
      expect((await trpcErrorOf(call())).code).toBe("UNAUTHORIZED");
    }
    expect(mocks.service.list).not.toHaveBeenCalled();
  });

  it("passes the signed-in user, not impersonated, to the service", async () => {
    await caller().list();
    await caller().unlink({ accountId: "acc_1" });
    await caller().previewLink({ token: "tok" });
    await caller().confirmLink({ token: "tok" });

    const sessionUser = { userId: USER_ID, isImpersonated: false };
    expect(mocks.service.list).toHaveBeenCalledWith(sessionUser);
    expect(mocks.service.unlink).toHaveBeenCalledWith(sessionUser, "acc_1");
    expect(mocks.service.previewLink).toHaveBeenCalledWith(sessionUser, "tok");
    expect(mocks.service.confirmLink).toHaveBeenCalledWith(sessionUser, "tok");
  });

  it("marks the session as impersonated when an admin acts as the user", async () => {
    signIn({ id: 1 });

    await caller().list();

    expect(mocks.service.list).toHaveBeenCalledWith({ userId: USER_ID, isImpersonated: true });
  });

  it.each([
    ["Forbidden", "FORBIDDEN", "oidc-link-not-allowed"],
    ["NotFound", "NOT_FOUND", "oidc-unlink-not-found"],
    ["BadRequest", "BAD_REQUEST", "oidc-unlink-last-method"],
  ] as const)("keeps a %s error's code and message", async (factory, code, message) => {
    mocks.service.unlink.mockRejectedValue(ErrorWithCode.Factory[factory](message));

    const error = await trpcErrorOf(caller().unlink({ accountId: "acc_1" }));

    expect(error.code).toBe(code);
    expect(error.message).toBe(message);
  });

  it("rejects bad input before the service", async () => {
    expect((await trpcErrorOf(caller().unlink({ accountId: "" }))).code).toBe("BAD_REQUEST");
    expect((await trpcErrorOf(caller().confirmLink({ token: "x".repeat(4097) }))).code).toBe("BAD_REQUEST");
    expect(mocks.service.unlink).not.toHaveBeenCalled();
    expect(mocks.service.confirmLink).not.toHaveBeenCalled();
  });
});
