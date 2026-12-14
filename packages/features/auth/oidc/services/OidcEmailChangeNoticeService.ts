import {
  OIDC_EMAIL_CHANGE_NOTICE_KEY,
  parseOidcEmailChangeNotice,
} from "@calcom/features/auth/oidc/lib/oidcEmailChangeNotice";
import type { PrismaOidcSignInRepository } from "@calcom/features/auth/oidc/repositories/PrismaOidcSignInRepository";
import type { OidcEmailChangeNoticeDto } from "@calcom/lib/dto/OidcSignInDto";

type NoticeRepository = Pick<PrismaOidcSignInRepository, "findMetadataById" | "updateMetadata">;

/**
 * Reads and closes the notice that OidcSignInService stores when the provider sent a new email
 * that Cal.diy cannot use (#131 criterion 31).
 */
export class OidcEmailChangeNoticeService {
  constructor(private readonly signInRepository: NoticeRepository) {}

  async find(userId: number): Promise<OidcEmailChangeNoticeDto | null> {
    const metadata = await this.signInRepository.findMetadataById(userId);
    if (!metadata) return null;
    const notice = parseOidcEmailChangeNotice(metadata[OIDC_EMAIL_CHANGE_NOTICE_KEY]);
    if (!notice || notice.dismissed) return null;
    return notice;
  }

  async dismiss(userId: number): Promise<void> {
    const metadata = await this.signInRepository.findMetadataById(userId);
    if (!metadata || !(OIDC_EMAIL_CHANGE_NOTICE_KEY in metadata)) return;
    const { [OIDC_EMAIL_CHANGE_NOTICE_KEY]: stored, ...rest } = metadata;
    const notice = parseOidcEmailChangeNotice(stored);
    if (notice?.dismissed) return;
    // The sign-in service writes no second notice for the same provider and new email, so a
    // notice that stays stored as dismissed does not come back at the next login. A deleted
    // notice would.
    await this.signInRepository.updateMetadata(
      userId,
      notice ? { ...rest, [OIDC_EMAIL_CHANGE_NOTICE_KEY]: { ...notice, dismissed: true } } : rest
    );
  }
}
