import { beforeEach, describe, expect, it, vi } from "vitest";

const { noticeService, getNoticeService } = vi.hoisted(() => {
  const noticeService = { find: vi.fn(), dismiss: vi.fn() };
  return { noticeService, getNoticeService: vi.fn(() => noticeService) };
});

vi.mock("@calcom/features/auth/oidc/di/OidcEmailChangeNoticeService.container", () => ({
  getOidcEmailChangeNoticeService: getNoticeService,
}));
vi.mock("@calcom/features/calendars/lib/CalendarManager", () => ({
  getCalendarCredentials: vi.fn(),
  getConnectedCalendars: vi.fn(),
}));
vi.mock("@calcom/prisma", () => ({ prisma: {} }));
vi.mock("./checkForInvalidAppCredentials", () => ({
  checkInvalidAppCredentials: vi.fn().mockResolvedValue([]),
}));
vi.mock("./shouldVerifyEmail.handler", () => ({
  shouldVerifyEmailHandler: vi.fn().mockResolvedValue({ id: 7, email: "ada@uni.edu", isVerified: true }),
}));

import { dismissOidcEmailChangeNoticeHandler } from "./dismissOidcEmailChangeNotice.handler";
import { getUserTopBannersHandler } from "./getUserTopBanners.handler";

type BannersContext = Parameters<typeof getUserTopBannersHandler>[0]["ctx"];
const ctx = { user: { id: 7, email: "ada@uni.edu" } } as BannersContext;

const notice = {
  providerName: "University SSO",
  newEmail: "ada.king@uni.edu",
  date: "2026-12-13T10:00:00.000Z",
};

beforeEach(() => {
  noticeService.find.mockReset();
  noticeService.dismiss.mockReset();
});

describe("getUserTopBannersHandler: oidcEmailChangeBanner (#176, #131 criterion 31)", () => {
  it("returns the provider name, the new email and the current email of the session user", async () => {
    noticeService.find.mockResolvedValue(notice);

    const banners = await getUserTopBannersHandler({ ctx });

    expect(noticeService.find).toHaveBeenCalledWith(7);
    expect(banners.oidcEmailChangeBanner).toEqual({
      providerName: "University SSO",
      newEmail: "ada.king@uni.edu",
      currentEmail: "ada@uni.edu",
    });
  });

  it("returns null when the user has no notice", async () => {
    noticeService.find.mockResolvedValue(null);

    const banners = await getUserTopBannersHandler({ ctx });

    expect(banners.oidcEmailChangeBanner).toBeNull();
  });

  it("returns null and still returns the other banners when the notice cannot be read", async () => {
    noticeService.find.mockRejectedValue(new Error("database is down"));

    const banners = await getUserTopBannersHandler({ ctx });

    expect(banners.oidcEmailChangeBanner).toBeNull();
    expect(banners.verifyEmailBanner).toBe(false);
    expect(banners.invalidAppCredentialBanners).toEqual([]);
  });
});

describe("getUserTopBannersHandler: the notice service cannot be built", () => {
  it("returns null for this banner and still returns the other banners", async () => {
    getNoticeService.mockImplementationOnce(() => {
      throw new Error("module did not load");
    });

    const banners = await getUserTopBannersHandler({ ctx });

    expect(banners.oidcEmailChangeBanner).toBeNull();
    expect(banners.verifyEmailBanner).toBe(false);
  });
});

describe("dismissOidcEmailChangeNoticeHandler (#176, #131 criterion 31)", () => {
  it("closes the notice of the session user, and of no other user", async () => {
    noticeService.dismiss.mockResolvedValue(undefined);

    await expect(dismissOidcEmailChangeNoticeHandler({ ctx: { user: { id: 7 } } })).resolves.toEqual({
      success: true,
    });
    expect(noticeService.dismiss).toHaveBeenCalledTimes(1);
    expect(noticeService.dismiss).toHaveBeenCalledWith(7);
  });
});
