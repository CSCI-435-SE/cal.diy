"use client";

import { OIDC_PROVIDER_ERROR_KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import { MAX_OIDC_PROVIDERS } from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import type { OidcDiscoveryStatusDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import type { OidcProviderWithCallbackUrlDto } from "@calcom/lib/dto/OidcProviderAdminDto";
import type { OidcEncryptionKeyStatusDto } from "@calcom/lib/dto/OidcProviderDto";
import { getErrorFromUnknown } from "@calcom/lib/errors";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react";
import { Alert } from "@calcom/ui/components/alert";
import { Button } from "@calcom/ui/components/button";
import { ConfirmationDialogContent, Dialog } from "@calcom/ui/components/dialog";
import { EmptyScreen } from "@calcom/ui/components/empty-screen";
import { Switch } from "@calcom/ui/components/form";
import { SkeletonContainer, SkeletonText } from "@calcom/ui/components/skeleton";
import { showToast } from "@calcom/ui/components/toast";
import { useState } from "react";
import { OidcDiscoveryResultAlert } from "./components/OidcDiscoveryResultAlert";
import { CopyCallbackUrlButton, OidcProviderFormDialog } from "./components/OidcProviderFormDialog";

type OidcProvider = OidcProviderWithCallbackUrlDto;

const ENCRYPTION_KEY_MESSAGE_KEYS: Record<Exclude<OidcEncryptionKeyStatusDto, "ok">, string> = {
  missing: "oidc_provider_encryption_key_missing",
  invalid_length: "oidc_provider_encryption_key_invalid_length",
};

// Shown under one row: why the provider was not turned on, or why it was not removed.
type RowNotice =
  | { providerId: string; kind: "enable_failed"; status: OidcDiscoveryStatusDto }
  | { providerId: string; kind: "linked_users"; linkedUserCount: number };

// Undefined provider: the Add dialog. Null: no dialog.
type FormDialogState = { provider?: OidcProvider } | null;

function RowNoticeAlert({ notice }: { notice: RowNotice }) {
  const { t } = useLocale();

  if (notice.kind === "enable_failed") {
    return (
      <OidcDiscoveryResultAlert
        className="mt-3"
        status={notice.status}
        title={t("oidc_provider_enable_failed")}
      />
    );
  }
  return (
    <Alert
      className="mt-3"
      severity="warning"
      message={t("oidc_provider_remove_linked_users", { count: notice.linkedUserCount })}
    />
  );
}

function IdentityProvidersSkeleton() {
  return (
    <SkeletonContainer>
      <div className="space-y-3 rounded-lg border border-subtle p-4">
        <SkeletonText className="h-5 w-48" />
        <SkeletonText className="h-4 w-72" />
      </div>
    </SkeletonContainer>
  );
}

// The server calls that act on providers already in the list.
function useOidcProviderListActions() {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const [notice, setNotice] = useState<RowNotice | null>(null);
  const [isMoving, setIsMoving] = useState(false);

  const reloadList = () => utils.viewer.admin.oidcProviders.list.invalidate();

  const showServerError = (error: unknown) => {
    const { message } = getErrorFromUnknown(error);
    if (
      message === OIDC_PROVIDER_ERROR_KEYS.changedConcurrently ||
      message === OIDC_PROVIDER_ERROR_KEYS.notFound
    ) {
      reloadList();
    }
    showToast(t(message), "error");
  };

  // The switch shows the server's state, so when the discovery check fails it simply stays off.
  // onSuccess waits for the reload, so the switch stays disabled until it shows the new state.
  const setEnabledMutation = trpc.viewer.admin.oidcProviders.setEnabled.useMutation({
    onSuccess: async (result) => {
      if (!result.saved && result.discovery) {
        setNotice({ providerId: result.provider.id, kind: "enable_failed", status: result.discovery.status });
        return;
      }
      showToast(
        t(result.provider.enabled ? "oidc_provider_turned_on" : "oidc_provider_turned_off"),
        "success"
      );
      await reloadList();
    },
    onError: showServerError,
  });

  const deleteMutation = trpc.viewer.admin.oidcProviders.delete.useMutation({
    onSuccess: (result, { id }) => {
      reloadList();
      if (result.deleted) {
        showToast(t("oidc_provider_removed"), "success");
        return;
      }
      setNotice({ providerId: id, kind: "linked_users", linkedUserCount: result.linkedUserCount });
    },
    onError: showServerError,
  });

  const updateMutation = trpc.viewer.admin.oidcProviders.update.useMutation();

  const toggle = (provider: OidcProvider, enabled: boolean) => {
    setNotice(null);
    setEnabledMutation.mutate({ id: provider.id, enabled });
  };

  const isToggling = (providerId: string) =>
    setEnabledMutation.isPending && setEnabledMutation.variables?.id === providerId;

  const remove = (providerId: string) => deleteMutation.mutate({ id: providerId });

  // Every provider is created at position 0 and ties are ordered by creation time, so swapping two
  // positions can change nothing. The whole list is renumbered instead: at most MAX_OIDC_PROVIDERS calls.
  // The arrows unlock only after the reload, because a move computed from the old positions would skip
  // rows that look unchanged and leave two providers on one position.
  const move = async (providers: OidcProvider[], from: number, to: number) => {
    const reordered = [...providers];
    [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
    const changes = reordered.flatMap((provider, position) =>
      provider.position === position ? [] : [{ id: provider.id, position }]
    );

    setIsMoving(true);
    try {
      await Promise.all(changes.map((change) => updateMutation.mutateAsync(change)));
    } catch (error) {
      showServerError(error);
    } finally {
      await reloadList();
      setIsMoving(false);
    }
  };

  return { notice, isMoving, isToggling, toggle, remove, move };
}

export default function IdentityProvidersView() {
  const { t } = useLocale();
  const listQuery = trpc.viewer.admin.oidcProviders.list.useQuery();
  const actions = useOidcProviderListActions();
  const [formDialog, setFormDialog] = useState<FormDialogState>(null);
  const [providerToRemove, setProviderToRemove] = useState<OidcProvider | null>(null);

  if (listQuery.isPending) return <IdentityProvidersSkeleton />;
  if (listQuery.isError) return <Alert severity="error" message={t(listQuery.error.message)} />;

  const { providers, encryptionKeyStatus } = listQuery.data;
  const encryptionKeyOk = encryptionKeyStatus === "ok";
  const nextPosition = providers.reduce((next, provider) => Math.max(next, provider.position + 1), 0);

  const addButton = (
    <Button StartIcon="plus" onClick={() => setFormDialog({})} disabled={!encryptionKeyOk}>
      {t("oidc_provider_add")}
    </Button>
  );

  return (
    <div className="space-y-6">
      {encryptionKeyStatus !== "ok" && (
        <Alert severity="error" message={t(ENCRYPTION_KEY_MESSAGE_KEYS[encryptionKeyStatus])} />
      )}

      {providers.length === 0 ? (
        <EmptyScreen
          Icon="shield"
          headline={t("oidc_provider_empty_title")}
          description={t("oidc_provider_empty_description")}
          buttonRaw={addButton}
        />
      ) : (
        <>
          <div className="flex justify-end">
            {providers.length >= MAX_OIDC_PROVIDERS ? (
              <p className="text-sm text-subtle">{t(OIDC_PROVIDER_ERROR_KEYS.limitReached)}</p>
            ) : (
              addButton
            )}
          </div>

          <ul className="divide-y divide-subtle rounded-lg border border-subtle">
            {providers.map((provider, index) => {
              const name = provider.displayName;
              return (
                <li key={provider.id} className="p-4">
                  <div className="flex items-center gap-3">
                    <div className="flex flex-col">
                      <Button
                        variant="icon"
                        color="minimal"
                        size="sm"
                        StartIcon="arrow-up"
                        aria-label={t("oidc_provider_move_up", { name })}
                        disabled={actions.isMoving || index === 0}
                        onClick={() => void actions.move(providers, index, index - 1)}
                      />
                      <Button
                        variant="icon"
                        color="minimal"
                        size="sm"
                        StartIcon="arrow-down"
                        aria-label={t("oidc_provider_move_down", { name })}
                        disabled={actions.isMoving || index === providers.length - 1}
                        onClick={() => void actions.move(providers, index, index + 1)}
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-emphasis">{name}</p>
                      <p className="truncate text-sm text-subtle">{provider.issuer}</p>
                    </div>
                    <Switch
                      checked={provider.enabled}
                      disabled={actions.isToggling(provider.id)}
                      aria-label={t("oidc_provider_enabled_switch_label", { name })}
                      onCheckedChange={(enabled) => actions.toggle(provider, enabled)}
                    />
                    <CopyCallbackUrlButton
                      callbackUrl={provider.callbackUrl}
                      variant="icon"
                      color="minimal"
                      StartIcon="clipboard"
                      aria-label={t("oidc_provider_copy_callback_url", { name })}
                    />
                    <Button color="secondary" onClick={() => setFormDialog({ provider })}>
                      {t("edit")}
                    </Button>
                    {!provider.enabled && (
                      <Button color="destructive" onClick={() => setProviderToRemove(provider)}>
                        {t("remove")}
                      </Button>
                    )}
                  </div>
                  {actions.notice?.providerId === provider.id && <RowNoticeAlert notice={actions.notice} />}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {formDialog && (
        <OidcProviderFormDialog
          provider={formDialog.provider}
          nextPosition={nextPosition}
          encryptionKeyOk={encryptionKeyOk}
          onClose={() => setFormDialog(null)}
        />
      )}

      <Dialog open={providerToRemove !== null} onOpenChange={(open) => !open && setProviderToRemove(null)}>
        {providerToRemove && (
          <ConfirmationDialogContent
            variety="danger"
            title={t("oidc_provider_remove_title", { name: providerToRemove.displayName })}
            confirmBtnText={t("remove")}
            onConfirm={() => actions.remove(providerToRemove.id)}>
            {t("oidc_provider_remove_description")}
          </ConfirmationDialogContent>
        )}
      </Dialog>
    </div>
  );
}
