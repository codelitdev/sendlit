"use client";

import {
  ClipboardList,
  Home,
  Images,
  Mail,
  MailCheck,
  Radio,
  Send,
  Settings,
  ShieldAlert,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@/components/dashboard/banner";
import { NavMain, type NavMainItem } from "@/components/dashboard/nav-main";
import { type CurrentAccount, NavUser } from "@/components/dashboard/nav-user";
import { TeamSwitcher } from "@/components/dashboard/team-switcher";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { listOrganizations, listTeams, type Organization, type Team } from "@/lib/api";
import { ApiError } from "@/lib/api-client";
import {
  clearTeamIdCookie,
  ORGANIZATION_CONTEXT_CHANGED,
  resolveCurrentOrganizationId,
  resolveCurrentTeamIdForOrganization,
  setOrganizationIdCookie,
  setTeamIdCookie,
  TEAMS_CHANGED,
} from "@/lib/tokens";

const NAV: NavMainItem[] = [
  { url: "/", title: "Home", icon: Home },
  { url: "/broadcasts", title: "Broadcasts", icon: Radio },
  { url: "/sequences", title: "Sequences", icon: Workflow },
  { url: "/contacts", title: "Contacts", icon: Users },
  { url: "/events", title: "Events", icon: Zap },
  { url: "/forms", title: "Signup forms", icon: ClipboardList },
];

const LIBRARY_NAV: NavMainItem[] = [
  { url: "/templates", title: "Templates", icon: Mail },
  { url: "/media", title: "Media", icon: Images },
];

const ACTIVITY_NAV: NavMainItem[] = [
  { url: "/transactional", title: "Transactional log", icon: MailCheck },
  { url: "/suppressions", title: "Suppressions", icon: ShieldAlert },
];

const SECONDARY_NAV: NavMainItem[] = [
  { url: "/settings", title: "Settings", icon: Settings },
];

async function fetchAccount(): Promise<CurrentAccount | null> {
  const res = await fetch("/api/auth/get-session", { cache: "no-store" });
  if (res.status === 401) {
    window.location.href = "/login";
    return new Promise<CurrentAccount>(() => {});
  }
  if (!res.ok) return null;
  const session = (await res.json()) as { user?: CurrentAccount };
  return session.user ?? null;
}

export function AppSidebar({
  statusPageUrl = null,
}: {
  statusPageUrl?: string | null;
}) {
  const [teams, setTeams] = useState<Team[]>([]);
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [currentTeamId, setCurrentTeamId] = useState<string | null>(null);
  const [account, setAccount] = useState<CurrentAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingTeams, setLoadingTeams] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [teamsResult, organizationsResult, userInfoResult] =
          await Promise.allSettled([listTeams(), listOrganizations(), fetchAccount()]);
        if (cancelled) return;

        if (teamsResult.status === "rejected") {
          throw teamsResult.reason;
        }
        if (organizationsResult.status === "rejected") {
          throw organizationsResult.reason;
        }
        const { items } = teamsResult.value;
        const { items: organizationItems } = organizationsResult.value;
        setTeams(items);
        setOrganizations(organizationItems);
        const initialOrganizationId = resolveCurrentOrganizationId(
          items,
          organizationItems,
        );
        setOrganizationId(initialOrganizationId);
        if (initialOrganizationId) {
          setOrganizationIdCookie(initialOrganizationId);
        }

        if (userInfoResult.status === "fulfilled" && userInfoResult.value) {
          setAccount(userInfoResult.value);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Failed to load teams");
      } finally {
        if (!cancelled) setLoadingTeams(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const reload = () => {
      void Promise.all([listTeams(), listOrganizations()])
        .then(([teamsResult, organizationsResult]) => {
          setTeams(teamsResult.items);
          setOrganizations(organizationsResult.items);
        })
        .catch((err: unknown) => {
          setError(err instanceof ApiError ? err.message : "Failed to refresh teams");
        });
      void fetchAccount()
        .then((user) => {
          if (user) setAccount(user);
        })
        .catch(() => undefined);
    };
    window.addEventListener(TEAMS_CHANGED, reload);
    return () => window.removeEventListener(TEAMS_CHANGED, reload);
  }, []);

  useEffect(() => {
    const onOrganizationChanged = (event: Event) => {
      setOrganizationId((event as CustomEvent<string>).detail);
    };
    window.addEventListener(ORGANIZATION_CONTEXT_CHANGED, onOrganizationChanged);
    return () =>
      window.removeEventListener(ORGANIZATION_CONTEXT_CHANGED, onOrganizationChanged);
  }, []);

  useEffect(() => {
    if (!organizationId) return;
    const nextTeamId = resolveCurrentTeamIdForOrganization(teams, organizationId);
    setCurrentTeamId(nextTeamId);
    if (nextTeamId) setTeamIdCookie(nextTeamId);
    else clearTeamIdCookie();
  }, [organizationId, teams]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        {teams.length > 0 || organizations.length > 0 ? (
          <TeamSwitcher
            teams={teams}
            organizations={organizations}
            currentOrganizationId={organizationId}
            currentTeamId={currentTeamId}
          />
        ) : loadingTeams ? (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                size="lg"
                className="pointer-events-none"
                aria-hidden
                tabIndex={-1}
              >
                <Skeleton className="aspect-square size-9 shrink-0 rounded-md" />
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <Skeleton className="h-4 w-20 max-w-full" />
                  <Skeleton className="h-3 w-28 max-w-full" />
                </div>
                <Skeleton className="ml-auto size-4 shrink-0" />
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        ) : (
          <SidebarMenu>
            <SidebarMenuItem className="flex h-12 items-center gap-2 px-2">
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <Send className="size-4" />
              </div>
              <span className="truncate text-sm font-medium group-data-[collapsible=icon]:hidden">
                {organizationId ? "No team in this organization" : "SendLit"}
              </span>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
      </SidebarHeader>

      {error && (
        <div className="px-2 group-data-[collapsible=icon]:hidden">
          <Banner>{error}</Banner>
        </div>
      )}

      <SidebarContent>
        <NavMain items={NAV} />
        <NavMain label="Library" items={LIBRARY_NAV} />
        <NavMain label="Activity" items={ACTIVITY_NAV} />
      </SidebarContent>

      <SidebarFooter className="p-0">
        <NavMain items={SECONDARY_NAV} />
        <div className="p-2">
          <NavUser user={account} statusPageUrl={statusPageUrl} />
        </div>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
