import { APP_NAME } from "@calcom/lib/constants";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import type { RouterOutputs } from "@calcom/trpc/react";
import { trpc } from "@calcom/trpc/react";
import { TopBanner } from "@calcom/ui/components/top-banner";

export type OidcEmailChangeBannerProps = {
  data: RouterOutputs["viewer"]["me"]["getUserTopBanners"]["oidcEmailChangeBanner"];
};

function OidcEmailChangeBanner({ data }: OidcEmailChangeBannerProps) {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const dismiss = trpc.viewer.me.dismissOidcEmailChangeNotice.useMutation({
    onSuccess: () => utils.viewer.me.getUserTopBanners.invalidate(),
  });

  if (!data) return null;

  return (
    <TopBanner
      icon="mail"
      variant="warning"
      text={t("oidc_email_change_notice", {
        providerName: data.providerName,
        newEmail: data.newEmail,
        currentEmail: data.currentEmail,
        appName: APP_NAME,
      })}
      actions={
        <button
          type="button"
          className="underline hover:cursor-pointer"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}>
          {t("dismiss")}
        </button>
      }
    />
  );
}

export default OidcEmailChangeBanner;
