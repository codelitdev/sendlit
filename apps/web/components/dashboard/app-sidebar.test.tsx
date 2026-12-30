import { afterEach, expect, it, mock } from "bun:test";
import { registerDom } from "@sendlit/test-utils/dom";
import type React from "react";

registerDom();

let organizationName = "Acme";
let userName = "Ada";

mock.module("@/lib/api", () => ({
  listOrganizations: async () => ({
    items: [{ organizationId: "org_1", name: organizationName }],
  }),
  listTeams: async () => ({
    items: [
      { teamId: "tm_1", name: "News", organizationId: "org_1", organizationName },
    ],
  }),
}));
mock.module("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: mock() }),
}));
mock.module("@/components/ui/sidebar", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    Sidebar: Box,
    SidebarContent: Box,
    SidebarFooter: Box,
    SidebarGroup: Box,
    SidebarGroupLabel: Box,
    SidebarHeader: Box,
    SidebarMenu: Box,
    SidebarMenuButton: Box,
    SidebarMenuItem: Box,
    SidebarRail: Box,
    useSidebar: () => ({ isMobile: false }),
  };
});

const { act, cleanup, render, screen } = await import("@testing-library/react");
const { notifyTeamsChanged } = await import("@/lib/tokens");
const { AppSidebar } = await import("./app-sidebar");

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

it("shows a renamed organization and user without a reload", async () => {
  globalThis.fetch = mock(async () =>
    Response.json({ user: { email: "ada@example.com", name: userName } }),
  ) as unknown as typeof fetch;
  render(<AppSidebar />);
  await screen.findByText("Acme");
  await screen.findByText("Ada");

  organizationName = "Acme Labs";
  userName = "Ada Lovelace";
  act(() => notifyTeamsChanged());

  expect(await screen.findByText("Acme Labs")).toBeTruthy();
  expect(await screen.findByText("Ada Lovelace")).toBeTruthy();
});
