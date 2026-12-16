import type { OidcConnectedLoginRowDto, OidcConnectedLoginsDto } from "@calcom/lib/dto/OidcConnectedLoginDto";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type MutationOptions = {
  onSuccess?: () => void;
  onError?: (error: { message: string }) => void;
  onSettled?: () => void;
};

const mocks = vi.hoisted(() => ({
  list: { data: undefined as unknown, isPending: false },
  me: { data: undefined as unknown },
  mutate: vi.fn(),
  isPending: false,
  mutationOptions: {} as MutationOptions,
  invalidateList: vi.fn(),
  showToast: vi.fn(),
  signIn: vi.fn(),
  searchParams: new URLSearchParams(),
  router: { push: vi.fn(), replace: vi.fn() },
}));

vi.mock("@calcom/trpc/react", () => ({
  trpc: {
    useUtils: () => ({ viewer: { connectedLogins: { list: { invalidate: mocks.invalidateList } } } }),
    viewer: {
      me: { get: { useQuery: () => mocks.me } },
      connectedLogins: {
        list: { useQuery: () => mocks.list },
        unlink: {
          useMutation: (options: MutationOptions) => {
            mocks.mutationOptions = options;
            return { mutate: mocks.mutate, isPending: mocks.isPending };
          },
        },
      },
    },
  },
}));

vi.mock("@calcom/lib/hooks/useLocale", () => ({
  useLocale: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? `${key}|${JSON.stringify(options)}` : key,
    i18n: { language: "en" },
  }),
}));

vi.mock("@calcom/lib/hooks/useCompatSearchParams", () => ({
  useCompatSearchParams: () => mocks.searchParams,
}));
vi.mock("@calcom/ui/components/toast", () => ({ showToast: mocks.showToast }));
vi.mock("next-auth/react", () => ({ signIn: mocks.signIn }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks.router }));

import ConnectedLoginsView from "../connected-logins-view";

function row(overrides: Partial<OidcConnectedLoginRowDto> = {}): OidcConnectedLoginRowDto {
  return {
    accountId: "acc_kc",
    providerId: "oidc-kc",
    displayName: "Keycloak",
    state: "enabled",
    providerEmail: "maria@corp.example",
    linkedAt: new Date("2026-12-15T10:00:00Z"),
    canUnlink: true,
    ...overrides,
  };
}

function showList(list: Partial<OidcConnectedLoginsDto>) {
  mocks.list = { data: { rows: [], available: [], readOnly: false, ...list }, isPending: false };
}

const rows = () => screen.getAllByTestId("connected-login-row");
const unlinkButtonOf = (element: HTMLElement) =>
  within(element).getByRole("button", { name: "connected_logins_unlink" });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isPending = false;
  mocks.searchParams = new URLSearchParams();
  mocks.me = { data: { identityProvider: "OIDC", passwordAdded: false } };
  mocks.mutate.mockImplementation(() => {
    mocks.mutationOptions.onSuccess?.();
    mocks.mutationOptions.onSettled?.();
  });
  mocks.signIn.mockResolvedValue(undefined);
  showList({});
});

const confirmUnlinkOf = (element: HTMLElement) => {
  fireEvent.click(unlinkButtonOf(element));
  fireEvent.click(within(screen.getByRole("dialog")).getByTestId("dialog-confirmation"));
};
const linkButton = () => screen.getByRole("button", { name: "connected_logins_link" });

describe("ConnectedLoginsView (#177 criterion 28)", () => {
  it("shows each link with its email and date, and Date unknown for a link made before the migration", () => {
    showList({
      rows: [
        row(),
        row({ accountId: "acc_old", providerId: "oidc-ak", displayName: "Authentik", linkedAt: null }),
      ],
    });

    render(<ConnectedLoginsView />);

    expect(within(rows()[0]).getByText("Keycloak")).toBeInTheDocument();
    expect(within(rows()[0]).getByText("maria@corp.example")).toBeInTheDocument();
    expect(within(rows()[0]).getByText(/^connected_logins_linked_on\|.*Dec 15, 2026/)).toBeInTheDocument();
    expect(within(rows()[1]).getByText("connected_logins_date_unknown")).toBeInTheDocument();
  });

  it("shows a disabled provider's link with the badge and note, and a removed provider's link by its email", () => {
    showList({
      rows: [
        row({ state: "disabled" }),
        row({
          accountId: "acc_gone",
          providerId: "oidc-gone",
          displayName: null,
          state: "removed",
          providerEmail: "old@idp.example",
        }),
      ],
    });

    render(<ConnectedLoginsView />);

    expect(within(rows()[0]).getByText("disabled")).toBeInTheDocument();
    expect(within(rows()[0]).getByText("connected_logins_disabled_note")).toBeInTheDocument();
    expect(within(rows()[1]).getByText("connected_logins_removed_provider")).toBeInTheDocument();
    expect(within(rows()[1]).getByText("old@idp.example")).toBeInTheDocument();
    expect(within(rows()[1]).queryByText("disabled")).not.toBeInTheDocument();
  });

  it("lists available providers in the order the server gives, and Link starts the provider's sign-in with prompt=login", () => {
    showList({
      available: [
        { providerId: "oidc-ak", displayName: "Authentik" },
        { providerId: "oidc-zz", displayName: "Zitadel" },
      ],
    });

    render(<ConnectedLoginsView />);
    const available = screen.getAllByTestId("available-provider");
    expect(available.map((item) => within(item).getByText(/Authentik|Zitadel/).textContent)).toEqual([
      "Authentik",
      "Zitadel",
    ]);

    fireEvent.click(within(available[1]).getByRole("button", { name: "connected_logins_link" }));

    expect(mocks.signIn).toHaveBeenCalledWith(
      "oidc-zz",
      { callbackUrl: "/settings/security/connected-logins" },
      { prompt: "login" }
    );
  });

  it("shows the empty state when there is no link and no provider to link", () => {
    render(<ConnectedLoginsView />);

    expect(screen.getByText("connected_logins_empty_title")).toBeInTheDocument();
    expect(screen.queryByTestId("alert")).not.toBeInTheDocument();
  });

  it("disables Unlink and links to the Password page for a user with no password who is not a CAL user", () => {
    showList({ rows: [row({ canUnlink: false })] });

    render(<ConnectedLoginsView />);

    expect(unlinkButtonOf(rows()[0])).toBeDisabled();
    expect(screen.getByText("connected_logins_set_password_first")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "connected_logins_go_to_password" })).toHaveAttribute(
      "href",
      "/settings/security/password"
    );
  });

  it("points a CAL user with no password to Forgot password, with no link to the Password page", () => {
    mocks.me = { data: { identityProvider: "CAL", passwordAdded: false } };
    showList({ rows: [row({ canUnlink: false })] });

    render(<ConnectedLoginsView />);

    expect(unlinkButtonOf(rows()[0])).toBeDisabled();
    expect(screen.getByText("connected_logins_use_forgot_password")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "connected_logins_go_to_password" })).not.toBeInTheDocument();
  });

  it("shows no explanation when every link can be unlinked", () => {
    showList({ rows: [row()] });

    render(<ConnectedLoginsView />);

    expect(unlinkButtonOf(rows()[0])).toBeEnabled();
    expect(screen.queryByTestId("alert")).not.toBeInTheDocument();
  });

  it("asks before unlinking, and Cancel deletes nothing", () => {
    showList({ rows: [row()] });
    render(<ConnectedLoginsView />);

    fireEvent.click(unlinkButtonOf(rows()[0]));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/connected_logins_unlink_title\|.*Keycloak/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "cancel" }));

    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("unlinks after confirmation, then reloads the list", () => {
    showList({ rows: [row()] });
    render(<ConnectedLoginsView />);

    fireEvent.click(unlinkButtonOf(rows()[0]));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("dialog-confirmation"));

    expect(mocks.mutate).toHaveBeenCalledWith({ accountId: "acc_kc" });
    expect(mocks.showToast).toHaveBeenCalledWith("connected_logins_unlinked", "success");
    expect(mocks.invalidateList).toHaveBeenCalled();
  });

  it("shows the already-removed notice, with no error toast, for a row a previous unlink removed", () => {
    mocks.mutate.mockImplementation(() => {
      mocks.mutationOptions.onError?.({ message: "oidc-unlink-not-found" });
      mocks.mutationOptions.onSettled?.();
    });
    showList({ rows: [row()] });
    render(<ConnectedLoginsView />);

    fireEvent.click(unlinkButtonOf(rows()[0]));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("dialog-confirmation"));

    expect(screen.getByText("connected_logins_already_removed")).toBeInTheDocument();
    expect(mocks.showToast).not.toHaveBeenCalled();
    expect(mocks.invalidateList).toHaveBeenCalled();
  });

  it("shows a refused unlink as an error and still reloads the list", () => {
    mocks.mutate.mockImplementation(() => {
      mocks.mutationOptions.onError?.({ message: "oidc-unlink-last-method" });
      mocks.mutationOptions.onSettled?.();
    });
    showList({ rows: [row()] });
    render(<ConnectedLoginsView />);

    fireEvent.click(unlinkButtonOf(rows()[0]));
    fireEvent.click(within(screen.getByRole("dialog")).getByTestId("dialog-confirmation"));

    expect(mocks.showToast).toHaveBeenCalledWith("oidc_unlink_last_method", "error");
    expect(mocks.invalidateList).toHaveBeenCalled();
  });

  it("disables the dialog's buttons while the unlink runs", () => {
    mocks.mutate.mockImplementation(() => undefined);
    showList({ rows: [row()] });
    const { rerender } = render(<ConnectedLoginsView />);
    fireEvent.click(unlinkButtonOf(rows()[0]));

    mocks.isPending = true;
    rerender(<ConnectedLoginsView />);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByTestId("dialog-confirmation")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "cancel" })).toBeDisabled();
  });

  it.each([
    ["already-linked", "connected_logins_already_linked_notice"],
    ["linked", "connected_logins_linked_notice"],
  ])("shows the %s notice from the URL", (notice, key) => {
    mocks.searchParams = new URLSearchParams({ notice });
    showList({ rows: [row()] });

    render(<ConnectedLoginsView />);

    expect(screen.getByText(key)).toBeInTheDocument();
  });

  it("ignores an unknown notice in the URL", () => {
    mocks.searchParams = new URLSearchParams({ notice: "<script>" });
    showList({ rows: [row()] });

    render(<ConnectedLoginsView />);

    expect(screen.queryByTestId("alert")).not.toBeInTheDocument();
  });

  it("shows the list read-only for an impersonated session, with the impersonation note instead of the explanations", () => {
    showList({
      rows: [row(), row({ accountId: "acc_ak", canUnlink: false })],
      available: [{ providerId: "oidc-zz", displayName: "Zitadel" }],
      readOnly: true,
    });

    render(<ConnectedLoginsView />);

    expect(rows()).toHaveLength(2);
    for (const element of rows()) expect(unlinkButtonOf(element)).toBeDisabled();
    expect(screen.getByRole("button", { name: "connected_logins_link" })).toBeDisabled();
    expect(screen.getByText("oidc_link_not_allowed")).toBeInTheDocument();
    expect(screen.queryByText("connected_logins_set_password_first")).not.toBeInTheDocument();
  });
});

describe("ConnectedLoginsView notices (#177 criteria 11, 13 and 20)", () => {
  it("drops the notice from the URL once shown, so a reload does not show it again", () => {
    mocks.searchParams = new URLSearchParams({ notice: "linked" });
    showList({ rows: [row()] });

    render(<ConnectedLoginsView />);

    expect(screen.getByText("connected_logins_linked_notice")).toBeInTheDocument();
    expect(mocks.router.replace).toHaveBeenCalledWith("/settings/security/connected-logins");
  });

  it("leaves the URL alone when it has no notice", () => {
    showList({ rows: [row()] });

    render(<ConnectedLoginsView />);

    expect(mocks.router.replace).not.toHaveBeenCalled();
  });

  it("clears the linked notice when the user unlinks a login", () => {
    mocks.searchParams = new URLSearchParams({ notice: "linked" });
    showList({ rows: [row()] });
    render(<ConnectedLoginsView />);

    confirmUnlinkOf(rows()[0]);

    expect(screen.queryByText("connected_logins_linked_notice")).not.toBeInTheDocument();
    expect(mocks.showToast).toHaveBeenCalledWith("connected_logins_unlinked", "success");
  });

  it("clears the already-removed notice when a later unlink succeeds", () => {
    showList({
      rows: [row(), row({ accountId: "acc_ak", providerId: "oidc-ak", displayName: "Authentik" })],
    });
    mocks.mutate.mockImplementationOnce(() => {
      mocks.mutationOptions.onError?.({ message: "oidc-unlink-not-found" });
      mocks.mutationOptions.onSettled?.();
    });
    render(<ConnectedLoginsView />);

    confirmUnlinkOf(rows()[0]);
    expect(screen.getByText("connected_logins_already_removed")).toBeInTheDocument();

    confirmUnlinkOf(rows()[1]);
    expect(screen.queryByText("connected_logins_already_removed")).not.toBeInTheDocument();
  });

  it("clears a notice when the user starts a link", () => {
    mocks.searchParams = new URLSearchParams({ notice: "already-linked" });
    showList({ rows: [row()], available: [{ providerId: "oidc-zz", displayName: "Zitadel" }] });
    render(<ConnectedLoginsView />);

    fireEvent.click(linkButton());

    expect(screen.queryByText("connected_logins_already_linked_notice")).not.toBeInTheDocument();
  });
});

describe("ConnectedLoginsView Link button (#177 criteria 7 and 22)", () => {
  beforeEach(() => {
    showList({
      available: [
        { providerId: "oidc-ak", displayName: "Authentik" },
        { providerId: "oidc-zz", displayName: "Zitadel" },
      ],
    });
  });

  const linkButtons = () => screen.getAllByRole("button", { name: "connected_logins_link" });

  it("disables every Link button while the redirect starts", () => {
    mocks.signIn.mockReturnValue(new Promise(() => undefined));
    render(<ConnectedLoginsView />);

    fireEvent.click(linkButtons()[0]);

    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    expect(mocks.showToast).not.toHaveBeenCalled();
  });

  it.each([
    ["the sign-in request fails", () => mocks.signIn.mockRejectedValue(new Error("network"))],
    [
      "the provider returns an error",
      () => mocks.signIn.mockResolvedValue({ error: "OAuthSignin", ok: false }),
    ],
  ])("enables the buttons again and says so when %s", async (_label, arrange) => {
    arrange();
    render(<ConnectedLoginsView />);

    fireEvent.click(linkButtons()[1]);

    await waitFor(() =>
      expect(mocks.showToast).toHaveBeenCalledWith("connected_logins_link_failed", "error")
    );
    for (const button of linkButtons()) expect(button).toBeEnabled();
  });

  it("enables the buttons again when the browser restores the page with Back", () => {
    mocks.signIn.mockReturnValue(new Promise(() => undefined));
    render(<ConnectedLoginsView />);
    fireEvent.click(linkButtons()[0]);

    act(() => {
      window.dispatchEvent(new Event("pageshow"));
    });

    for (const button of linkButtons()) expect(button).toBeEnabled();
  });

  it("stops listening for pageshow when the page unmounts", () => {
    const removeListener = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<ConnectedLoginsView />);

    unmount();

    expect(removeListener).toHaveBeenCalledWith("pageshow", expect.any(Function));
    removeListener.mockRestore();
  });
});
