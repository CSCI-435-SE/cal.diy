import { OIDC_PROVIDER_ERROR_KEYS as KEYS } from "@calcom/features/auth/oidc/lib/oidcProviderErrorKeys";
import type { OidcDiscoveryStatusDto } from "@calcom/lib/dto/OidcDiscoveryResultDto";
import type { OidcProviderWithCallbackUrlDto } from "@calcom/lib/dto/OidcProviderAdminDto";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OIDC_DISCOVERY_MESSAGE_KEYS } from "../components/OidcDiscoveryResultAlert";
import { OidcProviderFormDialog } from "../components/OidcProviderFormDialog";

type MutationOptions = {
  onSuccess?: (data: unknown) => void;
  onError?: (error: unknown) => void;
};

const mocks = vi.hoisted(() => ({
  createMutate: vi.fn(),
  updateMutate: vi.fn(),
  testDiscoveryMutate: vi.fn(),
  invalidateList: vi.fn(),
  showToast: vi.fn(),
  writeText: vi.fn(),
  options: {} as Record<"create" | "update" | "testDiscovery", MutationOptions>,
}));

function mutationMock(name: "create" | "update" | "testDiscovery", mutate: () => void) {
  return {
    useMutation: (options: MutationOptions) => {
      mocks.options[name] = options;
      return { mutate, isPending: false };
    },
  };
}

vi.mock("@calcom/trpc/react", () => ({
  trpc: {
    useUtils: () => ({
      viewer: { admin: { oidcProviders: { list: { invalidate: mocks.invalidateList } } } },
    }),
    viewer: {
      admin: {
        oidcProviders: {
          create: mutationMock("create", mocks.createMutate),
          update: mutationMock("update", mocks.updateMutate),
          testDiscovery: mutationMock("testDiscovery", mocks.testDiscoveryMutate),
        },
      },
    },
  },
}));

// Brackets make translation visible: a message shown as "[key]" went through t(), a bare key did not.
vi.mock("@calcom/lib/hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => `[${key}]`, i18n: { language: "en" } }),
}));

vi.mock("@calcom/ui/components/toast", () => ({ showToast: mocks.showToast }));

const tr = (key: string) => `[${key}]`;

const savedProvider: OidcProviderWithCallbackUrlDto = {
  id: "provider-1",
  displayName: "University SSO",
  issuer: "https://sso.example.edu/realms/staff",
  clientId: "cal-diy",
  scopes: "openid email profile",
  allowSignup: false,
  allowedDomains: ["example.edu"],
  enabled: false,
  position: 3,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
  callbackUrl: "http://localhost:3000/api/auth/callback/oidc-provider-1",
};

function renderDialog(props: Partial<ComponentProps<typeof OidcProviderFormDialog>> = {}) {
  const onClose = vi.fn();
  // The app provides this at its root; PasswordField's show/hide button needs it.
  render(
    <TooltipProvider>
      <OidcProviderFormDialog nextPosition={3} encryptionKeyOk onClose={onClose} {...props} />
    </TooltipProvider>
  );
  return { onClose };
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(tr(label)), { target: { value } });
}

function fillValidAddForm() {
  type("oidc_provider_display_name", "University SSO");
  type("oidc_provider_issuer", "https://sso.example.edu/realms/staff");
  type("client_id", "cal-diy");
  type("client_secret", "s3cret");
  type("oidc_provider_allowed_domains", "example.edu, staff.example.edu");
}

const clickSave = () => fireEvent.click(screen.getByRole("button", { name: tr("save") }));

describe("OidcProviderFormDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: mocks.writeText },
      configurable: true,
    });
    mocks.writeText.mockResolvedValue(undefined);
  });

  describe("validation", () => {
    it("shows translated messages next to the fields and saves nothing", async () => {
      renderDialog();

      clickSave();

      expect(await screen.findByText(tr(KEYS.displayNameRequired))).toBeInTheDocument();
      expect(screen.getByText(tr(KEYS.issuerRequired))).toBeInTheDocument();
      expect(screen.getByText(tr(KEYS.clientIdRequired))).toBeInTheDocument();
      expect(screen.getByText(tr(KEYS.clientSecretRequired))).toBeInTheDocument();
      expect(mocks.createMutate).not.toHaveBeenCalled();
    });

    it("shows an error on one allowed domain on the domains field", async () => {
      renderDialog();
      fillValidAddForm();
      type("oidc_provider_allowed_domains", "name@example.edu");

      clickSave();

      expect(await screen.findByText(tr(KEYS.allowedDomainIsEmail))).toBeInTheDocument();
      expect(mocks.createMutate).not.toHaveBeenCalled();
    });
  });

  describe("add, then the callback URL", () => {
    it("creates the provider last in the list and then shows its callback URL", async () => {
      mocks.createMutate.mockImplementation(() => mocks.options.create.onSuccess?.(savedProvider));
      renderDialog();
      expect(screen.getByText(tr("oidc_provider_callback_url_after_save"))).toBeInTheDocument();
      fillValidAddForm();

      clickSave();

      await waitFor(() =>
        expect(mocks.createMutate).toHaveBeenCalledWith(
          expect.objectContaining({
            displayName: "University SSO",
            clientSecret: "s3cret",
            allowedDomains: ["example.edu", "staff.example.edu"],
            position: 3,
          })
        )
      );
      expect(await screen.findByText(savedProvider.callbackUrl)).toBeInTheDocument();
      expect(screen.getByText(tr("oidc_provider_secret_is_set"))).toBeInTheDocument();
      expect(screen.queryByText(tr("oidc_provider_callback_url_after_save"))).not.toBeInTheDocument();
      expect(mocks.showToast).toHaveBeenCalledWith(tr("oidc_provider_saved"), "success");
      expect(mocks.invalidateList).toHaveBeenCalled();
    });

    it("copies the callback URL", async () => {
      renderDialog({ provider: savedProvider });

      fireEvent.click(screen.getByRole("button", { name: tr("copy") }));

      expect(mocks.writeText).toHaveBeenCalledWith(savedProvider.callbackUrl);
      await waitFor(() =>
        expect(mocks.showToast).toHaveBeenCalledWith(tr("sso_oidc_callback_copied"), "success")
      );
    });
  });

  describe("write-only client secret", () => {
    it("starts empty on edit and sends an empty secret, which keeps the stored one", async () => {
      renderDialog({ provider: savedProvider });
      const replaceSecret = screen.getByLabelText(tr("oidc_provider_replace_secret"));
      expect(replaceSecret).toHaveValue("");

      clickSave();

      await waitFor(() =>
        expect(mocks.updateMutate).toHaveBeenCalledWith(
          expect.objectContaining({ id: savedProvider.id, clientSecret: "" })
        )
      );
    });

    it("blocks the secret when the encryption key is not usable", () => {
      renderDialog({ provider: savedProvider, encryptionKeyOk: false });

      expect(screen.getByLabelText(tr("oidc_provider_replace_secret"))).toBeDisabled();
    });
  });

  describe("test connection", () => {
    const statuses = Object.keys(OIDC_DISCOVERY_MESSAGE_KEYS) as OidcDiscoveryStatusDto[];

    it.each(statuses)("tests the issuer in the form and shows the %s result", async (status) => {
      mocks.testDiscoveryMutate.mockImplementation(() => mocks.options.testDiscovery.onSuccess?.({ status }));
      renderDialog();
      type("oidc_provider_issuer", "https://sso.example.edu/realms/staff");

      fireEvent.click(screen.getByRole("button", { name: tr("oidc_provider_test_connection") }));

      expect(await screen.findByText(tr(OIDC_DISCOVERY_MESSAGE_KEYS[status]))).toBeInTheDocument();
      expect(mocks.testDiscoveryMutate).toHaveBeenCalledWith({
        issuer: "https://sso.example.edu/realms/staff",
      });
    });

    it("does not test an invalid issuer", async () => {
      renderDialog();
      type("oidc_provider_issuer", "not a url");

      fireEvent.click(screen.getByRole("button", { name: tr("oidc_provider_test_connection") }));

      expect(await screen.findByText(tr(KEYS.issuerInvalidUrl))).toBeInTheDocument();
      expect(mocks.testDiscoveryMutate).not.toHaveBeenCalled();
    });
  });

  describe("server answers", () => {
    it("keeps the dialog open when a new issuer fails the discovery check", async () => {
      mocks.updateMutate.mockImplementation(() =>
        mocks.options.update.onSuccess?.({
          saved: false,
          provider: savedProvider,
          discovery: { status: "unreachable" },
        })
      );
      const { onClose } = renderDialog({ provider: { ...savedProvider, enabled: true } });
      type("oidc_provider_issuer", "https://new-sso.example.edu");

      clickSave();

      expect(await screen.findByText(tr("oidc_provider_issuer_not_saved"))).toBeInTheDocument();
      expect(screen.getByText(tr("oidc_discovery_unreachable"))).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("shows a duplicate issuer and client ID under the issuer field", async () => {
      mocks.createMutate.mockImplementation(() =>
        mocks.options.create.onError?.({ message: KEYS.duplicateIssuerAndClientId })
      );
      renderDialog();
      fillValidAddForm();

      clickSave();

      await screen.findByText(tr(KEYS.duplicateIssuerAndClientId));
      // TextField's label, input and error share one wrapper, so the label's parent is the issuer field.
      const issuerField = screen.getByText(tr("oidc_provider_issuer"), { selector: "label" }).parentElement;
      if (!issuerField) throw new Error("The issuer label has no field wrapper");
      expect(within(issuerField).getByText(tr(KEYS.duplicateIssuerAndClientId))).toBeInTheDocument();
      expect(screen.queryByTestId("alert")).not.toBeInTheDocument();
    });

    it("shows the server's field errors on their fields", async () => {
      mocks.createMutate.mockImplementation(() =>
        mocks.options.create.onError?.({
          message: "Invalid input",
          data: { zodError: { formErrors: [], fieldErrors: { clientId: [KEYS.clientIdRequired] } } },
        })
      );
      renderDialog();
      fillValidAddForm();

      clickSave();

      expect(await screen.findByText(tr(KEYS.clientIdRequired))).toBeInTheDocument();
    });

    it("shows the provider limit when an eleventh provider is refused", async () => {
      mocks.createMutate.mockImplementation(() =>
        mocks.options.create.onError?.({ message: KEYS.limitReached })
      );
      renderDialog();
      fillValidAddForm();

      clickSave();

      expect(await screen.findByText(tr(KEYS.limitReached))).toBeInTheDocument();
    });
  });
});
