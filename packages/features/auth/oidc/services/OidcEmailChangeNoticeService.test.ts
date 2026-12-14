import { beforeEach, describe, expect, it, vi } from "vitest";
import { OidcEmailChangeNoticeService } from "./OidcEmailChangeNoticeService";

const signInRepository = { findMetadataById: vi.fn(), updateMetadata: vi.fn() };
const service = new OidcEmailChangeNoticeService(signInRepository);

const notice = {
  providerName: "University SSO",
  newEmail: "ada.king@uni.edu",
  date: "2026-12-13T10:00:00.000Z",
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("OidcEmailChangeNoticeService (#176, #131 criterion 31)", () => {
  describe("find", () => {
    it("returns the stored notice of that user", async () => {
      signInRepository.findMetadataById.mockResolvedValue({
        sessionTimeout: 30,
        oidcEmailChangeNotice: notice,
      });

      await expect(service.find(7)).resolves.toEqual(notice);
      expect(signInRepository.findMetadataById).toHaveBeenCalledWith(7);
    });

    it("returns null when the user has no notice", async () => {
      signInRepository.findMetadataById.mockResolvedValue({ sessionTimeout: 30 });

      await expect(service.find(7)).resolves.toBeNull();
    });

    it("returns null when the user does not exist", async () => {
      signInRepository.findMetadataById.mockResolvedValue(null);

      await expect(service.find(7)).resolves.toBeNull();
    });

    it.each([
      ["a text", "changed"],
      ["a notice with no new email", { providerName: "University SSO", date: notice.date }],
      ["a notice whose provider name is a number", { ...notice, providerName: 5 }],
    ])("returns null when the stored value is %s", async (_case, stored) => {
      signInRepository.findMetadataById.mockResolvedValue({ oidcEmailChangeNotice: stored });

      await expect(service.find(7)).resolves.toBeNull();
    });

    it("returns null when the user closed the notice", async () => {
      signInRepository.findMetadataById.mockResolvedValue({
        oidcEmailChangeNotice: { ...notice, dismissed: true },
      });

      await expect(service.find(7)).resolves.toBeNull();
    });

    it("writes nothing", async () => {
      signInRepository.findMetadataById.mockResolvedValue({ oidcEmailChangeNotice: notice });

      await service.find(7);

      expect(signInRepository.updateMetadata).not.toHaveBeenCalled();
    });
  });

  describe("dismiss", () => {
    it("keeps the notice stored as dismissed, with the other metadata keys", async () => {
      signInRepository.findMetadataById.mockResolvedValue({
        sessionTimeout: 30,
        oidcEmailChangeNotice: notice,
      });

      await service.dismiss(7);

      expect(signInRepository.updateMetadata).toHaveBeenCalledTimes(1);
      expect(signInRepository.updateMetadata).toHaveBeenCalledWith(7, {
        sessionTimeout: 30,
        oidcEmailChangeNotice: { ...notice, dismissed: true },
      });
    });

    it("writes nothing when the notice is already dismissed", async () => {
      signInRepository.findMetadataById.mockResolvedValue({
        oidcEmailChangeNotice: { ...notice, dismissed: true },
      });

      await service.dismiss(7);

      expect(signInRepository.updateMetadata).not.toHaveBeenCalled();
    });

    it("removes a stored value that is not a valid notice", async () => {
      signInRepository.findMetadataById.mockResolvedValue({ oidcEmailChangeNotice: "changed" });

      await service.dismiss(7);

      expect(signInRepository.updateMetadata).toHaveBeenCalledWith(7, {});
    });

    it("writes nothing when the user has no notice", async () => {
      signInRepository.findMetadataById.mockResolvedValue({ sessionTimeout: 30 });

      await service.dismiss(7);

      expect(signInRepository.updateMetadata).not.toHaveBeenCalled();
    });

    it("writes nothing when the user does not exist", async () => {
      signInRepository.findMetadataById.mockResolvedValue(null);

      await service.dismiss(7);

      expect(signInRepository.updateMetadata).not.toHaveBeenCalled();
    });
  });
});
