import { MAX_OIDC_PROVIDERS } from "@calcom/features/auth/oidc/lib/oidcProviderSchemas";
import type {
  OidcProviderListDto,
  OidcProviderWithCallbackUrlDto,
} from "@calcom/lib/dto/OidcProviderAdminDto";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import IdentityProvidersView from "../identity-providers-view";

type MutationOptions = {
  onSuccess?: (data: unknown, variables: { id: string }) => void;
  onError?: (error: unknown) => void;
};

const mocks = vi.hoisted(() => ({
  list: null as OidcProviderListDto | null,
  setEnabledMutate: vi.fn(),
  deleteMutate: vi.fn(),
  updateMutateAsync: vi.fn(),
  invalidateList: vi.fn(),
  showToast: vi.fn(),
  options: {} as Record<"setEnabled" | "delete", MutationOptions>,
}));

vi.mock("@calcom/trpc/react", () => ({
  trpc: {
    useUtils: () => ({
      viewer: { admin: { oidcProviders: { list: { invalidate: mocks.invalidateList } } } },
    }),
    viewer: {
      admin: {
        oidcProviders: {
          list: {
            useQuery: () => ({ isPending: false, isError: false, data: mocks.list }),
          },
          setEnabled: {
            useMutation: (options: MutationOptions) => {
              mocks.options.setEnabled = options;
              return { mutate: mocks.setEnabledMutate, isPending: false, variables: undefined };
            },
          },
          delete: {
            useMutation: (options: MutationOptions) => {
              mocks.options.delete = options;
              return { mutate: mocks.deleteMutate, isPending: false };
            },
          },
          update: {
            useMutation: () => ({ mutateAsync: mocks.updateMutateAsync, isPending: false }),
          },
        },
      },
    },
  },
}));

// Interpolation values are printed, so rows with the same label key can be told apart.
vi.mock("@calcom/lib/hooks/useLocale", () => ({
  useLocale: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `[${key} ${JSON.stringify(options)}]` : `[${key}]`,
    i18n: { language: "en" },
  }),
}));

vi.mock("@calcom/ui/components/toast", () => ({ showToast: mocks.showToast }));

// The dialog has its own tests; here it only reports what it was opened with.
vi.mock("../components/OidcProviderFormDialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/OidcProviderFormDialog")>()),
  OidcProviderFormDialog: ({
    provider,
    nextPosition,
  }: {
    provider?: OidcProviderWithCallbackUrlDto;
    nextPosition: number;
  }) => <div data-testid="form-dialog">{`${provider?.id ?? "new"} at ${nextPosition}`}</div>,
}));

const tr = (key: string, options?: Record<string, unknown>) =>
  options ? `[${key} ${JSON.stringify(options)}]` : `[${key}]`;

function makeProvider(id: string, overrides: Partial<OidcProviderWithCallbackUrlDto> = {}) {
  return {
    id,
    displayName: id,
    issuer: `https://${id.toLowerCase()}.example.edu`,
    clientId: "cal-diy",
    scopes: "openid email profile",
    allowSignup: false,
    allowedDomains: [],
    enabled: false,
    position: 0,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    callbackUrl: `http://localhost:3000/api/auth/callback/oidc-${id}`,
    ...overrides,
  } satisfies OidcProviderWithCallbackUrlDto;
}

function renderView(
  providers: OidcProviderWithCallbackUrlDto[],
  encryptionKeyStatus: OidcProviderListDto["encryptionKeyStatus"] = "ok"
) {
  mocks.list = { providers, encryptionKeyStatus };
  render(
    <TooltipProvider>
      <IdentityProvidersView />
    </TooltipProvider>
  );
}

describe("IdentityProvidersView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateMutateAsync.mockResolvedValue({ saved: true });
  });

  it("shows an empty state whose Add button opens the add form", () => {
    renderView([]);

    expect(screen.getByText(tr("oidc_provider_empty_title"))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: tr("oidc_provider_add") }));

    expect(screen.getByTestId("form-dialog")).toHaveTextContent("new at 0");
  });

  it("lists the providers in the order the server returns", () => {
    renderView([makeProvider("Alpha"), makeProvider("Bravo"), makeProvider("Charlie")]);

    const names = screen.getAllByRole("listitem").map((row) => row.querySelector("p")?.textContent);
    expect(names).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(screen.getByText("https://alpha.example.edu")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: tr("oidc_provider_move_up", { name: "Alpha" }) })
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: tr("oidc_provider_move_down", { name: "Charlie" }) })
    ).toBeDisabled();
  });

  describe("enable switch", () => {
    it("stays off and shows why when the discovery check fails", () => {
      const provider = makeProvider("Alpha");
      mocks.setEnabledMutate.mockImplementation(({ id }: { id: string }) =>
        mocks.options.setEnabled.onSuccess?.(
          { saved: false, provider, discovery: { status: "issuer_mismatch" } },
          { id }
        )
      );
      renderView([provider]);
      const toggle = screen.getByRole("switch", {
        name: tr("oidc_provider_enabled_switch_label", { name: "Alpha" }),
      });

      fireEvent.click(toggle);

      expect(mocks.setEnabledMutate).toHaveBeenCalledWith({ id: "Alpha", enabled: true });
      expect(toggle).not.toBeChecked();
      expect(screen.getByText(tr("oidc_provider_enable_failed"))).toBeInTheDocument();
      expect(screen.getByText(tr("oidc_discovery_issuer_mismatch"))).toBeInTheDocument();
      expect(mocks.invalidateList).not.toHaveBeenCalled();
    });

    it("reloads the list when the provider is turned on", () => {
      const provider = makeProvider("Alpha");
      mocks.setEnabledMutate.mockImplementation(({ id }: { id: string }) =>
        mocks.options.setEnabled.onSuccess?.(
          { saved: true, provider: { ...provider, enabled: true }, discovery: { status: "ok" } },
          { id }
        )
      );
      renderView([provider]);

      fireEvent.click(
        screen.getByRole("switch", { name: tr("oidc_provider_enabled_switch_label", { name: "Alpha" }) })
      );

      expect(mocks.showToast).toHaveBeenCalledWith(tr("oidc_provider_turned_on"), "success");
      expect(mocks.invalidateList).toHaveBeenCalled();
    });
  });

  it("renumbers the positions that change when a provider moves down", async () => {
    renderView([makeProvider("Alpha"), makeProvider("Bravo"), makeProvider("Charlie")]);

    fireEvent.click(screen.getByRole("button", { name: tr("oidc_provider_move_down", { name: "Alpha" }) }));

    // New order Bravo, Alpha, Charlie. Bravo is already at 0, so only Alpha and Charlie change.
    await waitFor(() => expect(mocks.invalidateList).toHaveBeenCalled());
    expect(mocks.updateMutateAsync).toHaveBeenCalledTimes(2);
    expect(mocks.updateMutateAsync).toHaveBeenCalledWith({ id: "Alpha", position: 1 });
    expect(mocks.updateMutateAsync).toHaveBeenCalledWith({ id: "Charlie", position: 2 });
  });

  it("keeps the arrows disabled until the reordered list has reloaded", async () => {
    let finishReload = () => {};
    mocks.invalidateList.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishReload = resolve;
      })
    );
    renderView([makeProvider("Alpha"), makeProvider("Bravo")]);
    const moveBravoUp = screen.getByRole("button", { name: tr("oidc_provider_move_up", { name: "Bravo" }) });

    fireEvent.click(screen.getByRole("button", { name: tr("oidc_provider_move_down", { name: "Alpha" }) }));

    await waitFor(() => expect(mocks.invalidateList).toHaveBeenCalled());
    expect(moveBravoUp).toBeDisabled();
    finishReload();
    await waitFor(() => expect(moveBravoUp).toBeEnabled());
  });

  it("removes only a disabled provider and says when users are linked to it", () => {
    mocks.deleteMutate.mockImplementation(({ id }: { id: string }) =>
      mocks.options.delete.onSuccess?.({ deleted: false, linkedUserCount: 3 }, { id })
    );
    renderView([makeProvider("Alpha", { enabled: true }), makeProvider("Bravo")]);
    expect(screen.getAllByRole("button", { name: tr("remove") })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: tr("remove") }));
    expect(screen.getByText(tr("oidc_provider_remove_title", { name: "Bravo" }))).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("dialog-confirmation"));

    expect(mocks.deleteMutate).toHaveBeenCalledWith({ id: "Bravo" });
    expect(screen.getByText(tr("oidc_provider_remove_linked_users", { count: 3 }))).toBeInTheDocument();
  });

  it("shows the limit instead of Add at the maximum number of providers", () => {
    renderView(Array.from({ length: MAX_OIDC_PROVIDERS }, (_, i) => makeProvider(`P${i}`, { position: i })));

    expect(screen.getByText(tr("oidc_provider_limit_reached"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: tr("oidc_provider_add") })).not.toBeInTheDocument();
  });

  it("names the encryption key and blocks Add when the key is missing", () => {
    renderView([makeProvider("Alpha")], "missing");

    expect(screen.getByText(tr("oidc_provider_encryption_key_missing"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: tr("oidc_provider_add") })).toBeDisabled();
  });

  it("opens Edit for a provider and gives a new provider the next free position", () => {
    renderView([
      makeProvider("Alpha", { position: 0 }),
      makeProvider("Bravo", { position: 4 }),
      makeProvider("Charlie", { position: 2 }),
    ]);

    fireEvent.click(screen.getAllByRole("button", { name: tr("edit") })[1]);

    expect(screen.getByTestId("form-dialog")).toHaveTextContent("Bravo at 5");
  });
});
