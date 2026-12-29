import { afterEach, expect, it, mock } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";

registerDom();

const notifyTeamsChanged = mock();

const realTokens = await import("@/lib/tokens");
mock.module("@/lib/tokens", () => ({
  ...realTokens,
  clearOrganizationIdCookie: mock(),
  clearTeamIdCookie: mock(),
  notifyTeamsChanged,
}));
mock.module("next/navigation", () => ({
  useRouter: () => ({ replace: mock() }),
  useSearchParams: () => new URLSearchParams(),
}));

const { cleanup, fireEvent, render, screen, waitFor } = await import(
  "@testing-library/react"
);
const { BreadcrumbProvider } = await import(
  "@/components/dashboard/breadcrumb-context"
);
const { default: AccountPage } = await import("./page");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

it("notifies the sidebar once the profile is saved", async () => {
  globalThis.fetch = mock(async () =>
    Response.json({ user: { email: "ada@example.com", name: "Ada" } }),
  ) as unknown as typeof fetch;
  render(
    <BreadcrumbProvider>
      <AccountPage />
    </BreadcrumbProvider>,
  );
  await screen.findByText("Ada");

  fireEvent.click(screen.getByRole("button", { name: "Edit profile" }));
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ada L" } });
  expect(notifyTeamsChanged).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  await waitFor(() => expect(notifyTeamsChanged).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Ada L")).toBeTruthy();
});
