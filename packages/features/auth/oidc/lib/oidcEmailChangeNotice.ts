import type { OidcEmailChangeNoticeDto } from "@calcom/lib/dto/OidcSignInDto";
import { z } from "zod";

/** The key in `User.metadata` that holds the notice (#131 criterion 31). */
export const OIDC_EMAIL_CHANGE_NOTICE_KEY = "oidcEmailChangeNotice";

const noticeSchema = z.object({
  providerName: z.string(),
  newEmail: z.string(),
  date: z.string(),
  dismissed: z.boolean().optional(),
});

export function parseOidcEmailChangeNotice(value: unknown): OidcEmailChangeNoticeDto | null {
  const parsed = noticeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
