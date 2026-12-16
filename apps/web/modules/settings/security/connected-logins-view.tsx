"use client";

import { getConnectedLoginErrorKey } from "@calcom/features/auth/oidc/lib/oidcConnectedLoginErrors";
import type { OidcConnectedLoginRowDto } from "@calcom/lib/dto/OidcConnectedLoginDto";
import { useCompatSearchParams } from "@calcom/lib/hooks/useCompatSearchParams";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react";
import { Alert } from "@calcom/ui/components/alert";
import { Badge } from "@calcom/ui/components/badge";
import { Button } from "@calcom/ui/components/button";
import { ConfirmationDialogContent, Dialog } from "@calcom/ui/components/dialog";
import { EmptyScreen } from "@calcom/ui/components/empty-screen";
import { SkeletonContainer, SkeletonText } from "@calcom/ui/components/skeleton";
import { showToast } from "@calcom/ui/components/toast";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { useEffect, useState } from "react";

export const CONNECTED_LOGINS_PATH = "/settings/security/connected-logins";
const UNLINK_NOT_FOUND = "oidc-unlink-not-found";

type Notice = "linked" | "already-linked" | "already-removed";

const NOTICE_KEYS: Record<Notice, string> = {
  linked: "connected_logins_linked_notice",
  "already-linked": "connected_logins_already_linked_notice",
  "already-removed": "connected_logins_already_removed",
};

function readNotice(value: string | null | undefined): Notice | null {
  return value === "linked" || value === "already-linked" ? value : null;
}

const SkeletonLoader = () => (
  <SkeletonContainer>
    <div className="stack-y-4 mt-6">
      <SkeletonText className="h-8 w-full" />
      <SkeletonText className="h-8 w-full" />
    </div>
  </SkeletonContainer>
);

/** Why Unlink is off, chosen by the user's state (#177 criteria 19 and 22). */
function UnlinkBlockedNote({ readOnly }: { readOnly: boolean }) {
  const { t } = useLocale();
  const { data: me } = trpc.viewer.me.get.useQuery({ includePasswordAdded: true });

  if (readOnly) return <Alert severity="neutral" message={t("oidc_link_not_allowed")} />;
  if (!me || me.passwordAdded) return null;
  if (me.identityProvider === "CAL") {
    return <Alert severity="neutral" message={t("connected_logins_use_forgot_password")} />;
  }
  return (
    <Alert
      severity="neutral"
      message={
        <>
          {t("connected_logins_set_password_first")}{" "}
          <Link href="/settings/security/password" className="underline">
            {t("connected_logins_go_to_password")}
          </Link>
        </>
      }
    />
  );
}

function LinkedRow({
  row,
  readOnly,
  onUnlink,
}: {
  row: OidcConnectedLoginRowDto;
  readOnly: boolean;
  onUnlink: (row: OidcConnectedLoginRowDto) => void;
}) {
  const { t, i18n } = useLocale();
  const name = row.state === "removed" ? t("connected_logins_removed_provider") : row.displayName;
  const date = row.linkedAt
    ? t("connected_logins_linked_on", {
        date: new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(row.linkedAt),
      })
    : t("connected_logins_date_unknown");

  return (
    <li className="flex items-start justify-between gap-4 p-4" data-testid="connected-login-row">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className="font-medium text-emphasis text-sm">{name}</span>
          {row.state === "disabled" && <Badge variant="gray">{t("disabled")}</Badge>}
        </div>
        <p className="text-sm text-subtle">{row.providerEmail}</p>
        <p className="text-subtle text-xs">{date}</p>
        {row.state === "disabled" && (
          <p className="mt-1 text-subtle text-xs">{t("connected_logins_disabled_note")}</p>
        )}
      </div>
      <Button color="secondary" disabled={readOnly || !row.canUnlink} onClick={() => onUnlink(row)}>
        {t("connected_logins_unlink")}
      </Button>
    </li>
  );
}

const ConnectedLoginsView = () => {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const router = useRouter();
  const params = useCompatSearchParams();
  const { data, isPending } = trpc.viewer.connectedLogins.list.useQuery();
  const [toUnlink, setToUnlink] = useState<OidcConnectedLoginRowDto | null>(null);
  const [notice, setNotice] = useState<Notice | null>(() => readNotice(params?.get("notice")));
  const [linkingProvider, setLinkingProvider] = useState<string | null>(null);
  const hasNoticeInUrl = params?.has("notice") ?? false;

  // The notice is kept in state, so the URL can drop it: a reload would show it again for nothing.
  useEffect(() => {
    if (hasNoticeInUrl) router.replace(CONNECTED_LOGINS_PATH);
  }, [hasNoticeInUrl, router]);

  // A page restored by the browser's Back button keeps its state, but the redirect it was waiting
  // for has been left, so the Link buttons must work again.
  useEffect(() => {
    const resetLink = () => setLinkingProvider(null);
    window.addEventListener("pageshow", resetLink);
    return () => window.removeEventListener("pageshow", resetLink);
  }, []);

  const unlinkMutation = trpc.viewer.connectedLogins.unlink.useMutation({
    onSuccess: () => {
      showToast(t("connected_logins_unlinked"), "success");
    },
    onError: (error) => {
      if (error.message === UNLINK_NOT_FOUND) {
        setNotice("already-removed");
        return;
      }
      showToast(t(getConnectedLoginErrorKey(error.message) ?? "something_went_wrong"), "error");
    },
    // Refused or not, the rows and canUnlink must match the database again (#177 criterion 22).
    onSettled: () => {
      setToUnlink(null);
      utils.viewer.connectedLogins.list.invalidate();
    },
  });

  if (isPending) return <SkeletonLoader />;
  if (!data) return <Alert severity="error" message={t("something_went_wrong")} />;

  const { rows, available, readOnly } = data;
  const blocked = rows.some((row) => !row.canUnlink);

  const failLink = () => {
    setLinkingProvider(null);
    showToast(t("connected_logins_link_failed"), "error");
  };

  const startLink = (providerId: string) => {
    setNotice(null);
    setLinkingProvider(providerId);
    // prompt=login makes the provider ask for the password again, so a provider session left open
    // in this browser cannot attach an identity without the user noticing (ADR-005 rule 5).
    // On success the browser leaves this page; signIn only returns when the redirect did not start.
    signIn(providerId, { callbackUrl: CONNECTED_LOGINS_PATH }, { prompt: "login" }).then((result) => {
      if (result?.error) failLink();
    }, failLink);
  };

  return (
    <div className="stack-y-6 rounded-b-lg border border-subtle border-t-0 px-4 py-6 sm:px-6">
      {notice && <Alert severity="info" message={t(NOTICE_KEYS[notice])} />}
      {(readOnly || blocked) && <UnlinkBlockedNote readOnly={readOnly} />}

      {rows.length === 0 && available.length === 0 ? (
        <EmptyScreen
          Icon="key"
          headline={t("connected_logins_empty_title")}
          description={t("connected_logins_empty_description")}
        />
      ) : (
        <>
          {rows.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold text-emphasis text-sm">
                {t("connected_logins_linked_heading")}
              </h3>
              <ul className="divide-y divide-subtle rounded-md border border-subtle">
                {rows.map((row) => (
                  <LinkedRow key={row.accountId} row={row} readOnly={readOnly} onUnlink={setToUnlink} />
                ))}
              </ul>
            </section>
          )}
          {available.length > 0 && (
            <section>
              <h3 className="mb-2 font-semibold text-emphasis text-sm">
                {t("connected_logins_available_heading")}
              </h3>
              <ul className="divide-y divide-subtle rounded-md border border-subtle">
                {available.map((provider) => (
                  <li
                    key={provider.providerId}
                    className="flex items-center justify-between gap-4 p-4"
                    data-testid="available-provider">
                    <span className="font-medium text-emphasis text-sm">{provider.displayName}</span>
                    <Button
                      color="secondary"
                      disabled={readOnly || linkingProvider !== null}
                      loading={linkingProvider === provider.providerId}
                      onClick={() => startLink(provider.providerId)}>
                      {t("connected_logins_link")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <Dialog open={toUnlink !== null} onOpenChange={(open) => !open && setToUnlink(null)}>
        {toUnlink && (
          <ConfirmationDialogContent
            variety="danger"
            title={t("connected_logins_unlink_title", {
              provider: toUnlink.displayName ?? t("connected_logins_removed_provider"),
            })}
            confirmBtnText={t("connected_logins_unlink")}
            cancelBtnText={t("cancel")}
            isPending={unlinkMutation.isPending}
            onConfirm={(event) => {
              // Keeps the dialog open until the request ends, so its button shows the request running.
              event.preventDefault();
              setNotice(null);
              unlinkMutation.mutate({ accountId: toUnlink.accountId });
            }}>
            {t("connected_logins_unlink_description", { email: toUnlink.providerEmail })}
          </ConfirmationDialogContent>
        )}
      </Dialog>
    </div>
  );
};

export default ConnectedLoginsView;
