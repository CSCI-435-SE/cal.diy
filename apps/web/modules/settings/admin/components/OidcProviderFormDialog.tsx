import { OIDC_PROVIDER_ERROR_KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import {
  OIDC_DEFAULT_SCOPES,
  oidcProviderCreateSchema,
  oidcProviderUpdateSchema,
} from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import type { OidcDiscoveryStatusDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import type { OidcProviderWithCallbackUrlDto } from "@calcom/lib/dto/OidcProviderAdminDto";
import { useCopy } from "@calcom/lib/hooks/useCopy";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react";
import { Alert } from "@calcom/ui/components/alert";
import { Badge } from "@calcom/ui/components/badge";
import type { ButtonBaseProps } from "@calcom/ui/components/button";
import { Button } from "@calcom/ui/components/button";
import { Dialog, DialogClose, DialogContent, DialogFooter } from "@calcom/ui/components/dialog";
import {
  CheckboxField,
  Form,
  Label,
  PasswordField,
  TextAreaField,
  TextField,
} from "@calcom/ui/components/form";
import { showToast } from "@calcom/ui/components/toast";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import type { FieldErrors, Resolver } from "react-hook-form";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { OidcDiscoveryResultAlert } from "./OidcDiscoveryResultAlert";

type OidcProvider = OidcProviderWithCallbackUrlDto;

// The allowed domains are edited as text, one per line or separated by commas.
type FormValues = {
  displayName: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  allowSignup: boolean;
  allowedDomains: string;
};

const FORM_FIELDS: readonly (keyof FormValues)[] = [
  "displayName",
  "issuer",
  "clientId",
  "clientSecret",
  "scopes",
  "allowSignup",
  "allowedDomains",
];

function isFormField(field: unknown): field is keyof FormValues {
  return FORM_FIELDS.some((name) => name === field);
}

// The provider DTO has no secret, so the secret field always starts empty: the secret is write-only.
function toFormValues(provider?: OidcProvider): FormValues {
  return {
    displayName: provider?.displayName ?? "",
    issuer: provider?.issuer ?? "",
    clientId: provider?.clientId ?? "",
    clientSecret: "",
    scopes: provider?.scopes ?? OIDC_DEFAULT_SCOPES,
    allowSignup: provider?.allowSignup ?? false,
    allowedDomains: provider?.allowedDomains.join("\n") ?? "",
  };
}

function toRequest(values: FormValues) {
  const allowedDomains = values.allowedDomains
    .split(/[\n,]/)
    .map((domain) => domain.trim())
    .filter(Boolean);
  return { ...values, allowedDomains };
}

// #152's schemas use translation keys as messages and TextField shows a message as is, so the messages
// are translated here. An error on one domain has the path allowedDomains.<index>; like the server's
// flatten(), it is filed under the first path segment so it shows on the field.
function createResolver(
  schema: typeof oidcProviderCreateSchema | typeof oidcProviderUpdateSchema,
  t: (key: string) => string
): Resolver<FormValues> {
  return (values) => {
    const result = schema.safeParse(toRequest(values));
    if (result.success) return { values, errors: {} };

    const errors: FieldErrors<FormValues> = {};
    for (const issue of result.error.issues) {
      const [field] = issue.path;
      if (isFormField(field) && !errors[field]) {
        errors[field] = { type: "validate", message: t(issue.message) };
      }
    }
    return { values: {}, errors };
  };
}

// errorFormatter.ts sends a failed input check as data.zodError, which the client types as unknown.
const serverFieldErrorsSchema = z.object({
  zodError: z.object({ fieldErrors: z.record(z.array(z.string()).optional()) }),
});

type DiscoveryNotice = { status: OidcDiscoveryStatusDto; title?: string };

type OidcProviderFormDialogProps = {
  provider?: OidcProvider;
  /** The position a new provider gets, so it is listed last. */
  nextPosition: number;
  encryptionKeyOk: boolean;
  onClose: () => void;
};

type OidcProviderFormProps = Omit<OidcProviderFormDialogProps, "provider"> & {
  provider?: OidcProvider;
  onCreated: (provider: OidcProvider) => void;
};

function OidcProviderForm({
  provider,
  nextPosition,
  encryptionKeyOk,
  onCreated,
  onClose,
}: OidcProviderFormProps) {
  const { t } = useLocale();
  const utils = trpc.useUtils();
  const [discovery, setDiscovery] = useState<DiscoveryNotice | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const allowedDomainsId = useId();
  const form = useForm<FormValues>({
    defaultValues: toFormValues(provider),
    resolver: createResolver(provider ? oidcProviderUpdateSchema : oidcProviderCreateSchema, t),
  });

  const reloadList = () => void utils.viewer.admin.oidcProviders.list.invalidate();

  const handleServerError = (error: { message: string; data?: unknown }) => {
    const parsed = serverFieldErrorsSchema.safeParse(error.data);
    if (parsed.success) {
      let shownOnField = false;
      for (const [field, messages] of Object.entries(parsed.data.zodError.fieldErrors)) {
        const message = messages?.[0];
        if (isFormField(field) && message) {
          form.setError(field, { type: "server", message: t(message) });
          shownOnField = true;
        }
      }
      if (shownOnField) return;
    }

    if (error.message === OIDC_PROVIDER_ERROR_KEYS.duplicateIssuerAndClientId) {
      form.setError("issuer", { type: "server", message: t(error.message) });
      return;
    }
    if (
      error.message === OIDC_PROVIDER_ERROR_KEYS.changedConcurrently ||
      error.message === OIDC_PROVIDER_ERROR_KEYS.notFound
    ) {
      reloadList();
    }
    setFormError(t(error.message));
  };

  const createMutation = trpc.viewer.admin.oidcProviders.create.useMutation({
    onSuccess: (created) => {
      showToast(t("oidc_provider_saved"), "success");
      reloadList();
      onCreated(created);
    },
    onError: handleServerError,
  });

  const updateMutation = trpc.viewer.admin.oidcProviders.update.useMutation({
    onSuccess: (result) => {
      if (!result.saved && result.discovery) {
        setDiscovery({ status: result.discovery.status, title: t("oidc_provider_issuer_not_saved") });
        return;
      }
      showToast(t("oidc_provider_saved"), "success");
      reloadList();
      onClose();
    },
    onError: handleServerError,
  });

  const testDiscoveryMutation = trpc.viewer.admin.oidcProviders.testDiscovery.useMutation({
    onSuccess: (result) => setDiscovery({ status: result.status }),
    onError: handleServerError,
  });

  const onTestConnection = async () => {
    setDiscovery(null);
    setFormError(null);
    const issuerIsValid = await form.trigger("issuer");
    if (!issuerIsValid) return;
    testDiscoveryMutation.mutate({ issuer: form.getValues("issuer") });
  };

  const onSubmit = (values: FormValues) => {
    setDiscovery(null);
    setFormError(null);
    const request = toRequest(values);
    if (provider) {
      updateMutation.mutate({ id: provider.id, ...request });
      return;
    }
    createMutation.mutate({ ...request, position: nextPosition });
  };

  return (
    <Form form={form} handleSubmit={onSubmit} className="space-y-4">
      <TextField
        label={t("oidc_provider_display_name")}
        hint={t("oidc_provider_display_name_hint")}
        {...form.register("displayName")}
      />

      <div>
        <TextField
          label={t("oidc_provider_issuer")}
          hint={t("oidc_provider_issuer_hint")}
          {...form.register("issuer")}
        />
        <Button
          type="button"
          color="secondary"
          className="mt-2"
          loading={testDiscoveryMutation.isPending}
          onClick={onTestConnection}>
          {t("oidc_provider_test_connection")}
        </Button>
        {discovery && (
          <OidcDiscoveryResultAlert className="mt-2" status={discovery.status} title={discovery.title} />
        )}
      </div>

      <TextField label={t("client_id")} {...form.register("clientId")} />

      {provider ? (
        <div>
          <Badge variant="green">{t("oidc_provider_secret_is_set")}</Badge>
          <PasswordField
            label={t("oidc_provider_replace_secret")}
            hint={t("oidc_provider_replace_secret_hint")}
            autoComplete="new-password"
            disabled={!encryptionKeyOk}
            {...form.register("clientSecret")}
          />
        </div>
      ) : (
        <PasswordField
          label={t("client_secret")}
          autoComplete="new-password"
          disabled={!encryptionKeyOk}
          {...form.register("clientSecret")}
        />
      )}

      <TextField
        label={t("oidc_provider_scopes")}
        hint={t("oidc_provider_scopes_hint")}
        {...form.register("scopes")}
      />

      <CheckboxField description={t("oidc_provider_allow_signup")} {...form.register("allowSignup")} />

      <div>
        {/* TextAreaField puts its own id on the label but not on the textarea, so the id is passed to both. */}
        <TextAreaField
          id={allowedDomainsId}
          labelProps={{ htmlFor: allowedDomainsId }}
          label={t("oidc_provider_allowed_domains")}
          rows={3}
          {...form.register("allowedDomains")}
        />
        <p className="mt-1 text-sm text-subtle">{t("oidc_provider_allowed_domains_hint")}</p>
      </div>

      <CallbackUrl provider={provider} />

      {formError && <Alert severity="error" message={formError} />}

      <DialogFooter>
        <DialogClose />
        <Button type="submit" loading={createMutation.isPending || updateMutation.isPending}>
          {t("save")}
        </Button>
      </DialogFooter>
    </Form>
  );
}

function CallbackUrl({ provider }: { provider?: OidcProvider }) {
  const { t } = useLocale();

  if (!provider) {
    return (
      <div>
        <Label>{t("oidc_provider_callback_url")}</Label>
        <p className="text-sm text-subtle">{t("oidc_provider_callback_url_after_save")}</p>
      </div>
    );
  }

  return (
    <div>
      <Label>{t("oidc_provider_callback_url")}</Label>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded-md bg-subtle px-2 py-1.5 text-sm">
          {provider.callbackUrl}
        </code>
        <CopyCallbackUrlButton callbackUrl={provider.callbackUrl} color="secondary" StartIcon="clipboard">
          {t("copy")}
        </CopyCallbackUrlButton>
      </div>
      <p className="mt-2 text-sm text-subtle">{t("oidc_provider_callback_url_register")}</p>
    </div>
  );
}

// From ButtonBaseProps, not ButtonProps: ButtonProps is a link-or-button union that Omit would collapse.
type CopyCallbackUrlButtonProps = {
  callbackUrl: string;
  children?: ReactNode;
  className?: string;
  "aria-label"?: string;
} & Omit<ButtonBaseProps, "onClick">;

export function OidcProviderFormDialog({
  provider: initialProvider,
  nextPosition,
  encryptionKeyOk,
  onClose,
}: OidcProviderFormDialogProps) {
  const { t } = useLocale();
  // The callback URL contains the provider id, so it exists only after the first save. The dialog then
  // stays open on the saved provider, which shows the URL for the admin to register at the provider.
  const [provider, setProvider] = useState(initialProvider);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        enableOverflow
        title={
          provider
            ? t("oidc_provider_edit_title", { name: provider.displayName })
            : t("oidc_provider_add_title")
        }>
        {/* Keyed by id so that after a create the form remounts in edit mode, with the update schema. */}
        <OidcProviderForm
          key={provider?.id ?? "new"}
          provider={provider}
          nextPosition={nextPosition}
          encryptionKeyOk={encryptionKeyOk}
          onCreated={setProvider}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

export function CopyCallbackUrlButton({ callbackUrl, ...buttonProps }: CopyCallbackUrlButtonProps) {
  const { t } = useLocale();
  const { copyToClipboard } = useCopy();

  return (
    <Button
      type="button"
      {...buttonProps}
      onClick={() =>
        copyToClipboard(callbackUrl, {
          onSuccess: () => showToast(t("sso_oidc_callback_copied"), "success"),
          onFailure: () => showToast(t("error"), "error"),
        })
      }
    />
  );
}
