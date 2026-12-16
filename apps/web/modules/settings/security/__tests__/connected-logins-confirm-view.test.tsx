import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

type MutationOptions = {
  onSuccess?: (result: { status: "linked" | "already-linked" }) => void;
  onSettled?: () => void;
};

const mocks = vi.hoisted(() => ({
  preview: {} as { data?: unknown; error?: { message: string } | null; isPending: boolean },
  previewInput: vi.fn(),
  mutate: vi.fn(),
  mutation: { isPending: false, isSuccess: false, error: null as { message: string } | null },
  mutationOptions: {} as MutationOptions,
  invalidateList: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@calcom/trpc/react", () => ({
  trpc: {
    useUtils: () => ({ viewer: { connectedLogins: { list: { invalidate: mocks.invalidateList } } } }),
    viewer: {
      connectedLogins: {
        previewLink: {
          useQuery: (input: unknown, options: unknown) => {
            mocks.previewInput(input, options);
            return mocks.preview;
          },
        },
        confirmLink: {
          useMutation: (options: MutationOptions) => {
            mocks.mutationOptions = options;
            return { mutate: mocks.mutate, ...mocks.mutation };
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
  }),
}));

vi.mock("@calcom/lib/hooks/useCompatSearchParams", () => ({
  useCompatSearchParams: () => mocks.searchParams,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));

import ConnectedLoginsConfirmView from "../connected-logins-confirm-view";

const PREVIEW = { providerId: "oidc-kc", displayName: "Keycloak", providerEmail: "maria@corp.example" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchParams = new URLSearchParams({ token: "tok" });
  mocks.preview = { data: PREVIEW, error: null, isPending: false };
  mocks.mutation = { isPending: false, isSuccess: false, error: null };
  mocks.mutate.mockImplementation(() => {
    mocks.mutationOptions.onSuccess?.({ status: "linked" });
    mocks.mutationOptions.onSettled?.();
  });
});

describe("ConnectedLoginsConfirmView (#177 criteria 13 and 28)", () => {
  it("shows the provider's name and email with Confirm and Cancel", () => {
    render(<ConnectedLoginsConfirmView />);

    expect(screen.getByText("Keycloak")).toBeInTheDocument();
    expect(screen.getByText("maria@corp.example")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "confirm" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "cancel" })).toBeEnabled();
    expect(mocks.previewInput).toHaveBeenCalledWith(
      { token: "tok" },
      expect.objectContaining({ retry: false })
    );
  });

  it("Cancel returns to Connected logins and writes nothing", () => {
    render(<ConnectedLoginsConfirmView />);

    fireEvent.click(screen.getByRole("button", { name: "cancel" }));

    expect(mocks.push).toHaveBeenCalledWith("/settings/security/connected-logins");
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it.each([
    ["linked", "linked"],
    ["already-linked", "already-linked"],
  ] as const)("Confirm sends the token, then shows the list with the %s notice", (status, notice) => {
    mocks.mutate.mockImplementation(() => {
      mocks.mutationOptions.onSuccess?.({ status });
      mocks.mutationOptions.onSettled?.();
    });
    render(<ConnectedLoginsConfirmView />);

    fireEvent.click(screen.getByRole("button", { name: "confirm" }));

    expect(mocks.mutate).toHaveBeenCalledWith({ token: "tok" });
    expect(mocks.push).toHaveBeenCalledWith(`/settings/security/connected-logins?notice=${notice}`);
    expect(mocks.invalidateList).toHaveBeenCalled();
  });

  it.each([
    ["running", { isPending: true, isSuccess: false, error: null }],
    ["done and the page is leaving", { isPending: false, isSuccess: true, error: null }],
  ])("disables both buttons while the confirm is %s", (_label, mutation) => {
    mocks.mutation = mutation;

    render(<ConnectedLoginsConfirmView />);

    expect(screen.getByRole("button", { name: "cancel" })).toBeDisabled();
    expect(
      screen.getAllByRole("button").find((button) => button.textContent?.includes("confirm"))
    ).toBeDisabled();
  });

  it("shows a refused confirm's message and keeps the page", () => {
    mocks.mutation = { isPending: false, isSuccess: false, error: { message: "oidc-link-already-linked" } };

    render(<ConnectedLoginsConfirmView />);

    expect(screen.getByText("oidc_link_already_linked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "confirm" })).toBeEnabled();
  });

  it.each([
    ["oidc-link-invalid", "oidc_link_invalid"],
    ["oidc-link-provider-disabled", "oidc_link_provider_disabled"],
    ["oidc-link-not-allowed", "oidc_link_not_allowed"],
    ["INTERNAL_SERVER_ERROR", "something_went_wrong"],
  ])("shows %s from the preview with a way back, and no Confirm", (message, key) => {
    mocks.preview = { data: undefined, error: { message }, isPending: false };

    render(<ConnectedLoginsConfirmView />);

    expect(screen.getByText(key)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "connected_logins_back" })).toHaveAttribute(
      "href",
      "/settings/security/connected-logins"
    );
    expect(screen.queryByRole("button", { name: "confirm" })).not.toBeInTheDocument();
  });

  it("treats a page with no token as an invalid link", () => {
    mocks.searchParams = new URLSearchParams();

    render(<ConnectedLoginsConfirmView />);

    expect(screen.getByText("oidc_link_invalid")).toBeInTheDocument();
    expect(mocks.previewInput).toHaveBeenCalledWith(
      { token: "" },
      expect.objectContaining({ enabled: false })
    );
  });
});
