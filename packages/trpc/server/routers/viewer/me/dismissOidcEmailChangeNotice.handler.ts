import { getOidcEmailChangeNoticeService } from "@calcom/features/auth/oidc/di/OidcEmailChangeNoticeService.container";
import type { TrpcSessionUser } from "@calcom/trpc/server/types";

type Props = {
  ctx: {
    user: Pick<NonNullable<TrpcSessionUser>, "id">;
  };
};

export const dismissOidcEmailChangeNoticeHandler = async ({ ctx }: Props) => {
  await getOidcEmailChangeNoticeService().dismiss(ctx.user.id);
  return { success: true };
};
