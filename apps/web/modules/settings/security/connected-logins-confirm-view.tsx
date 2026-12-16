"use client";

import { getConnectedLoginErrorKey } from "@calcom/features/auth/oidc/lib/oidcConnectedLoginErrors";
import { useCompatSearchParams } from "@calcom/lib/hooks/useCompatSearchParams";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react";
import { Alert } from "@calcom/ui/components/alert";
import { Button } from "@calcom/ui/components/button";
import { SkeletonContainer, SkeletonText } from "@calcom/ui/components/skeleton";
import { useRouter } from "next/navigation";
import { CONNECTED_LOGINS_PATH } from "./connected-logins-view";

function errorKeyOf(error: { message: string } | null | undefined): string {
  return getConnectedLoginErrorKey(error?.message) ?? "something_went_wrong";
}

/** The confirm page of a link (#177 criterion 13). Nothing is written until Confirm. */
const ConnectedLoginsConfirmView = () => {
  const { t } = useLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const token = useCompatSearchParams()?.get("token") ?? "";

  const preview = trpc.viewer.connectedLogins.previewLink.useQuery(
    { token },
    { enabled: token.length > 0, retry: false }
  );
  const confirm = trpc.viewer.connectedLogins.confirmLink.useMutation({
    onSuccess: (result) => {
      router.push(`${CONNECTED_LOGINS_PATH}?notice=${result.status}`);
    },
    onSettled: () => {
      utils.viewer.connectedLogins.list.invalidate();
    },
  });

  const backButton = (
    <Button color="secondary" href={CONNECTED_LOGINS_PATH}>
      {t("connected_logins_back")}
    </Button>
  );

  if (!token) {
    return <Alert severity="error" message={t("oidc_link_invalid")} actions={backButton} />;
  }
  if (preview.isPending) {
    return (
      <SkeletonContainer>
        <SkeletonText className="mt-6 h-8 w-full" />
      </SkeletonContainer>
    );
  }
  if (preview.error || !preview.data) {
    return <Alert severity="error" message={t(errorKeyOf(preview.error))} actions={backButton} />;
  }

  // Stays disabled after success too: the page is leaving, and a second click would only repeat it.
  const busy = confirm.isPending || confirm.isSuccess;

  return (
    <div className="stack-y-6 rounded-b-lg border border-subtle border-t-0 px-4 py-6 sm:px-6">
      <div>
        <p className="font-medium text-emphasis text-sm">{preview.data.displayName}</p>
        <p className="text-sm text-subtle">{preview.data.providerEmail}</p>
      </div>
      <p className="text-default text-sm">
        {t("connected_logins_confirm_description", { provider: preview.data.displayName })}
      </p>
      {confirm.error && <Alert severity="error" message={t(errorKeyOf(confirm.error))} />}
      <div className="flex gap-2">
        <Button disabled={busy} loading={confirm.isPending} onClick={() => confirm.mutate({ token })}>
          {t("confirm")}
        </Button>
        <Button color="secondary" disabled={busy} onClick={() => router.push(CONNECTED_LOGINS_PATH)}>
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
};

export default ConnectedLoginsConfirmView;
