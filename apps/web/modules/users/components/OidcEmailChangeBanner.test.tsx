import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OidcEmailChangeBanner from "./OidcEmailChangeBanner";

const { mutate, invalidate, mutationState } = vi.hoisted(() => ({
  mutate: vi.fn(),
  invalidate: vi.fn(),
  mutationState: { isPending: false, onSuccess: undefined as undefined | (() => void) },
}));

vi.mock("@calcom/lib/hooks/useLocale", () => ({
  useLocale: () => ({
    t: (key: string, values?: Record<string, string>) => (values ? `${key} ${JSON.stringify(values)}` : key),
  }),
}));

vi.mock("@calcom/lib/constants", () => ({ APP_NAME: "Cal.diy" }));

vi.mock("@calcom/trpc/react", () => ({
  trpc: {
    useUtils: () => ({ viewer: { me: { getUserTopBanners: { invalidate } } } }),
    viewer: {
      me: {
        dismissOidcEmailChangeNotice: {
          useMutation: (options: { onSuccess: () => void }) => {
            mutationState.onSuccess = options.onSuccess;
            return { mutate, isPending: mutationState.isPending };
          },
        },
      },
    },
  },
}));

vi.mock("@calcom/ui/components/top-banner", () => ({
  TopBanner: ({ text, actions }: { text: string; actions?: ReactNode }) => (
    <div>
      <span data-testid="banner-text">{text}</span>
      {actions}
    </div>
  ),
}));

const data = {
  providerName: "University SSO",
  newEmail: "ada.king@uni.edu",
  currentEmail: "ada@uni.edu",
};

beforeEach(() => {
  mutate.mockReset();
  invalidate.mockReset();
  mutationState.isPending = false;
});

describe("OidcEmailChangeBanner (#131 criterion 31)", () => {
  it("renders nothing when the user has no notice", () => {
    const { container } = render(<OidcEmailChangeBanner data={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the translated notice with the provider name, the new email and the current email", () => {
    render(<OidcEmailChangeBanner data={data} />);

    expect(screen.getByTestId("banner-text")).toHaveTextContent(
      `oidc_email_change_notice ${JSON.stringify({ ...data, appName: "Cal.diy" })}`
    );
  });

  it("removes the notice when the user clicks Dismiss", () => {
    render(<OidcEmailChangeBanner data={data} />);

    fireEvent.click(screen.getByRole("button", { name: "dismiss" }));

    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it("loads the banners again after the notice is removed", () => {
    render(<OidcEmailChangeBanner data={data} />);

    mutationState.onSuccess?.();

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("disables the button while the request runs", () => {
    mutationState.isPending = true;

    render(<OidcEmailChangeBanner data={data} />);

    expect(screen.getByRole("button", { name: "dismiss" })).toBeDisabled();
  });
});
