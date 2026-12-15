import type { OidcDiscoveryStatusDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { Alert } from "@calcom/ui/components/alert";

type OidcDiscoveryResultAlertProps = {
  status: OidcDiscoveryStatusDto;
  title?: string;
  className?: string;
};

// A Record rather than a template string, so a new discovery status fails the type check until it has
// a message, and the translation test can check every key.
export const OIDC_DISCOVERY_MESSAGE_KEYS: Record<OidcDiscoveryStatusDto, string> = {
  ok: "oidc_discovery_ok",
  unreachable: "oidc_discovery_unreachable",
  not_discovery_document: "oidc_discovery_not_discovery_document",
  issuer_mismatch: "oidc_discovery_issuer_mismatch",
  unsupported_flow: "oidc_discovery_unsupported_flow",
};

export function OidcDiscoveryResultAlert({ status, title, className }: OidcDiscoveryResultAlertProps) {
  const { t } = useLocale();
  return (
    <Alert
      severity={status === "ok" ? "info" : "error"}
      title={title}
      message={t(OIDC_DISCOVERY_MESSAGE_KEYS[status])}
      className={className}
    />
  );
}
