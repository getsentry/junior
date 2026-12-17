import { useEffect, useMemo, useRef } from "react";
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import type {
  ActorProfileReport,
  AutomationList,
  AutomationListItem,
  CodePersonReport,
} from "@sentry/junior/api/schema";
import type { LocationDetailReport } from "@sentry/junior/api/schema";
import {
  CONTENT_VERSION_HEADER,
  threadFeedSchema,
  threadStatsReportSchema,
  codeOverviewReportSchema,
  codePersonReportSchema,
  codeRepositoryReportSchema,
  cacheHealthReportSchema,
  cacheWarmingSavingsReportSchema,
  statsReportSchema,
} from "@sentry/junior/api/schema";
import {
  actorDirectoryReportSchema,
  actorProfileReportSchema,
  locationDetailReportSchema,
  locationDirectoryReportSchema,
  personalSpendReportSchema,
  automationExecutionListSchema,
  automationListPageSchema,
  automationListSchema,
  automationSummarySchema,
  automationRunListSchema,
  automationVersionListSchema,
} from "@sentry/junior/api/schema";
import {
  joinThreadFeedPages,
  type ThreadFeedPage,
} from "./threads/threadFeedCache";
import {
  pluginOperationalReportFeedSchema,
  pluginsSchema,
  skillDetailReportSchema,
  skillReportsSchema,
  userPageListSchema,
} from "@sentry/junior/api/schema";
import type { CodeChangeState } from "@sentry/junior-plugin-api";

import {
  dashboardBootstrapSchema,
  dashboardConfigSchema,
  dashboardIdentitySchema,
} from "../api/schema";
import { usePinOrderSaving } from "./threads/useReorderPinnedThreads";
import { fetchDashboardJson } from "./http";
import { readRevalidated, revalidatedJsonQuery } from "./revalidation";
import { readResponseJson } from "./sentry";
import type { DashboardCoreData, SystemPluginsData } from "./types";

declare global {
  interface Window {
    __JUNIOR_DASHBOARD_BOOTSTRAP__?: unknown;
  }
}

const dashboardMetadataStaleTimeMs = 5 * 60_000;

function takeDashboardBootstrap(): DashboardCoreData | undefined {
  if (typeof window === "undefined") return undefined;
  const embedded = window.__JUNIOR_DASHBOARD_BOOTSTRAP__;
  delete window.__JUNIOR_DASHBOARD_BOOTSTRAP__;
  const parsed = dashboardBootstrapSchema.safeParse(embedded);
  return parsed.success ? parsed.data : undefined;
}

export function dashboardCoreQueryOptions() {
  return queryOptions({
    queryKey: ["dashboard", "core"],
    queryFn: async ({ signal }): Promise<DashboardCoreData> => {
      const [me, config] = await Promise.all([
        fetchDashboardJson(dashboardIdentitySchema, "/api/me", signal),
        fetchDashboardJson(dashboardConfigSchema, "/api/config", signal),
      ]);
      return {
        config,
        me,
      };
    },
    initialData: takeDashboardBootstrap,
    initialDataUpdatedAt: () => performance.timeOrigin,
    retry: false,
    staleTime: dashboardMetadataStaleTimeMs,
  });
}

export function useDashboardCoreData() {
  return useQuery(dashboardCoreQueryOptions());
}

export function usePluginsData() {
  return useQuery({
    queryKey: ["dashboard", "plugins"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(pluginsSchema, "/api/plugins", signal),
    retry: false,
    staleTime: dashboardMetadataStaleTimeMs,
  });
}

export function usePluginUserPagesData() {
  return useQuery({
    queryKey: ["dashboard", "plugin-user-pages"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(userPageListSchema, "/api/user-pages", signal).then(
        ({ pages }) => pages,
      ),
    retry: false,
    staleTime: dashboardMetadataStaleTimeMs,
  });
}

export function useThreadsData(search = "") {
  const pinOrderSaving = usePinOrderSaving();
  const include = search ? "" : "links,media";
  return useInfiniteQuery({
    enabled: !pinOrderSaving,
    queryKey: ["dashboard", "conversations", "viewer", { include, search }],
    queryFn: ({ client, pageParam, queryKey, signal }) => {
      const params = new URLSearchParams();
      if (search) params.set("q", search);
      if (include) params.set("include", include);
      if (pageParam) params.set("cursor", pageParam);
      const query = params.toString();
      const cached =
        client.getQueryData<InfiniteData<ThreadFeedPage, string | undefined>>(
          queryKey,
        );
      const index = cached?.pageParams.indexOf(pageParam) ?? -1;
      const page = index >= 0 ? cached?.pages[index] : undefined;
      return readRevalidated<ThreadFeedPage>(
        {
          header: CONTENT_VERSION_HEADER,
          path: `/api/threads${query ? `?${query}` : ""}`,
          signal,
        },
        page && { data: page, version: page.pageVersion },
        async (response, pageVersion) => {
          const read = await readResponseJson(response, threadFeedSchema);
          return pageVersion ? { ...read, pageVersion } : read;
        },
      );
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
    select: joinThreadFeedPages,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useCodeOverviewData(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["dashboard", "code"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(codeOverviewReportSchema, "/api/code", signal),
    retry: false,
  });
}

export function useCodeRepositoryData(
  repositoryId: string | undefined,
  state?: CodeChangeState,
) {
  return useQuery({
    enabled: Boolean(repositoryId),
    queryKey: ["dashboard", "code", "repositories", repositoryId, state],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        codeRepositoryReportSchema,
        `/api/code/repositories/${encodeURIComponent(repositoryId!)}${
          state ? `?state=${state}` : ""
        }`,
        signal,
      ),
    retry: false,
  });
}

export function useCodeRepositoryThreadsData(
  repositoryId: string | undefined,
  search = "",
) {
  return useQuery({
    enabled: Boolean(repositoryId),
    queryKey: [
      "dashboard",
      "conversations",
      "code-repository",
      { repositoryId, search },
    ],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ codeRepositoryId: repositoryId! });
      if (search) params.set("q", search);
      return fetchDashboardJson(
        threadFeedSchema,
        `/api/threads?${params.toString()}`,
        signal,
      );
    },
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export const automationKeys = {
  lists: () => ["dashboard", "automations", "list"] as const,
  list: (search: string) => [...automationKeys.lists(), search] as const,
  activityPages: (search: string) =>
    [...automationKeys.lists(), "activity-pages", search] as const,
  runs: () => ["dashboard", "automations", "runs"] as const,
  one: (id: string | undefined) =>
    ["dashboard", "automations", "one", id] as const,
  detail: (id: string | undefined) =>
    [...automationKeys.one(id), "detail"] as const,
  edit: (id: string) => [...automationKeys.one(id), "edit"] as const,
  executions: (id: string | undefined) =>
    [...automationKeys.one(id), "executions"] as const,
  versions: (id: string | undefined) =>
    [...automationKeys.one(id), "versions"] as const,
};

export function useAutomationsData(enabled: boolean, search: string) {
  return useQuery({
    enabled,
    queryKey: automationKeys.list(search),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationListSchema,
        `/api/automations${search ? `?${search}` : ""}`,
        signal,
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useAutomationPagesData(enabled: boolean, search: string) {
  const query = useInfiniteQuery({
    enabled,
    initialPageParam: "",
    queryKey: automationKeys.activityPages(search),
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams(search);
      params.set("sort", "activity");
      if (pageParam) params.set("cursor", pageParam);
      return fetchDashboardJson(
        automationListPageSchema,
        `/api/automations?${params.toString()}`,
        signal,
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const pages = query.data?.pages;
  const automations = useMemo(
    () => (pages ?? []).flatMap((page) => page.automations),
    [pages],
  );
  return { automations, first: pages?.[0], query };
}

export function useCachedAutomationListItem(
  id: string | undefined,
): AutomationListItem | undefined {
  const queryClient = useQueryClient();
  if (!id) return undefined;
  for (const [, data] of queryClient.getQueriesData<
    AutomationList | InfiniteData<AutomationList>
  >({ queryKey: automationKeys.lists() })) {
    const lists = data && "pages" in data ? data.pages : data ? [data] : [];
    for (const list of lists) {
      const found = list.automations?.find(
        (automation) => automation.id === id,
      );
      if (found) return found;
    }
  }
  return undefined;
}

function automationDetailQuery(id: string | undefined) {
  return queryOptions({
    queryKey: automationKeys.detail(id),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationSummarySchema,
        `/api/automations/${encodeURIComponent(id!)}`,
        signal,
      ),
    retry: false,
  });
}

export function useAutomationData(enabled: boolean, id: string | undefined) {
  return useQuery({
    ...automationDetailQuery(id),
    enabled: enabled && Boolean(id),
  });
}

export function useAutomationRunsData(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: automationKeys.runs(),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationRunListSchema,
        "/api/automations/runs",
        signal,
      ),
    retry: false,
  });
}

export function useAutomationExecutionsData(
  enabled: boolean,
  automationId: string | undefined,
) {
  return useQuery({
    ...automationExecutionsQuery(automationId),
    enabled: enabled && Boolean(automationId),
  });
}

function automationExecutionsQuery(automationId: string | undefined) {
  return queryOptions({
    queryKey: automationKeys.executions(automationId),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationExecutionListSchema,
        `/api/automations/${encodeURIComponent(automationId!)}/executions`,
        signal,
      ),
    retry: false,
  });
}

const HOVER_INTENT_MS = 150;

export function usePrefetchAutomation(id: string) {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void queryClient.prefetchQuery(automationDetailQuery(id));
      void queryClient.prefetchQuery(automationExecutionsQuery(id));
    }, HOVER_INTENT_MS);
  };
  const cancel = () => clearTimeout(timer.current);
  return {
    onBlur: cancel,
    onFocus: start,
    onPointerEnter: (event: { pointerType: string }) => {
      if (event.pointerType !== "touch") start();
    },
    onPointerLeave: cancel,
  };
}

export function useAutomationVersionsData(
  enabled: boolean,
  automationId: string | undefined,
) {
  return useQuery({
    enabled: enabled && Boolean(automationId),
    queryKey: automationKeys.versions(automationId),
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        automationVersionListSchema,
        `/api/automations/${encodeURIComponent(automationId!)}/versions`,
        signal,
      ),
    retry: false,
  });
}

export function useActorDirectoryData(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["dashboard", "people"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(actorDirectoryReportSchema, "/api/people", signal),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: dashboardAggregateStaleTimeMs,
  });
}

export function useActorProfileData(email: string | undefined) {
  return useQuery({
    enabled: Boolean(email),
    queryKey: ["dashboard", "people", email],
    queryFn: async ({ signal }): Promise<ActorProfileReport> =>
      fetchDashboardJson(
        actorProfileReportSchema,
        `/api/people/${encodeURIComponent(email!)}`,
        signal,
      ),
    retry: false,
  });
}

export function useActorPluginReportsData(email: string | undefined) {
  return useQuery({
    enabled: Boolean(email),
    queryKey: ["dashboard", "people", email, "plugin-reports"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        pluginOperationalReportFeedSchema,
        `/api/people/${encodeURIComponent(email!)}/plugin-reports`,
        signal,
      ),
    retry: false,
  });
}

export function useActorCodeData(email: string | undefined) {
  return useQuery({
    enabled: Boolean(email),
    queryKey: ["dashboard", "people", email, "code"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        codePersonReportSchema,
        `/api/people/${encodeURIComponent(email!)}/code`,
        signal,
      ),
    retry: false,
  });
}

export function useActorOpenCodeChanges(email: string | undefined) {
  return useInfiniteQuery({
    enabled: Boolean(email),
    queryKey: ["dashboard", "people", email, "code", "open"],
    queryFn: ({ pageParam, signal }) =>
      fetchDashboardJson(
        codePersonReportSchema,
        `/api/people/${encodeURIComponent(email!)}/code${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page: CodePersonReport) =>
      page.changes.at(-1)?.state === "open" ? page.nextCursor : undefined,
    retry: false,
  });
}

export function usePersonalSpendData(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ["dashboard", "personal-spend"],
    queryFn: revalidatedJsonQuery(
      personalSpendReportSchema,
      "/api/people/me/spend",
    ),
    retry: false,
    staleTime: 0,
  });
}

export function useLocationDirectoryData(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ["dashboard", "locations"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        locationDirectoryReportSchema,
        "/api/locations",
        signal,
      ),
    retry: false,
  });
}

export function useLocationDetailData(locationId: string | undefined) {
  return useQuery({
    enabled: Boolean(locationId),
    queryKey: ["dashboard", "locations", locationId],
    queryFn: async ({ signal }): Promise<LocationDetailReport> =>
      fetchDashboardJson(
        locationDetailReportSchema,
        `/api/locations/${encodeURIComponent(locationId!)}`,
        signal,
      ),
    retry: false,
  });
}

export function useSkillsData(options: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: ["dashboard", "skills"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(skillReportsSchema, "/api/skills", signal),
    retry: false,
    staleTime: dashboardMetadataStaleTimeMs,
  });
}

export function useSkillDetail(name: string) {
  return useQuery({
    queryKey: ["dashboard", "skills", name],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        skillDetailReportSchema,
        `/api/skills/${encodeURIComponent(name)}`,
        signal,
      ),
    retry: false,
    staleTime: dashboardMetadataStaleTimeMs,
  });
}

const dashboardAggregateStaleTimeMs = 5 * 60_000;

export function usePluginReportsData() {
  return useQuery({
    queryKey: ["dashboard", "plugin-reports"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        pluginOperationalReportFeedSchema,
        "/api/plugin-reports",
        signal,
      ),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: dashboardAggregateStaleTimeMs,
  });
}

export function useThreadStatsData(options: { enabled?: boolean } = {}) {
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: ["dashboard", "conversation-stats"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(threadStatsReportSchema, "/api/threads/stats", signal),
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: dashboardAggregateStaleTimeMs,
  });
}

export function useStatsData() {
  return useQuery({
    queryKey: ["dashboard", "stats"],
    queryFn: ({ signal }) =>
      fetchDashboardJson(statsReportSchema, "/api/stats", signal),
    retry: false,
  });
}

export function useCacheWarmingSavings(days: number) {
  return useQuery({
    queryKey: ["dashboard", "cache-warming", "savings", days],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        cacheWarmingSavingsReportSchema,
        `/api/cache-warming/savings?days=${days}`,
        signal,
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useCacheHealth(window: "24h" | "7d") {
  return useQuery({
    queryKey: ["dashboard", "cache-warming", "health", window],
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        cacheHealthReportSchema,
        `/api/cache-warming/health?window=${window}`,
        signal,
      ),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useSystemPluginsData() {
  const pluginsQuery = usePluginsData();
  const skillsQuery = useSkillsData();
  const pluginReportsQuery = usePluginReportsData();
  const dataReady = pluginsQuery.data && skillsQuery.data;
  return {
    data: dataReady
      ? ({
          pluginReportsError: Boolean(pluginReportsQuery.error),
          ...(pluginReportsQuery.data
            ? { pluginReports: pluginReportsQuery.data }
            : undefined),
          pluginReportsLoading: pluginReportsQuery.isPending,
          plugins: pluginsQuery.data,
          skills: skillsQuery.data,
        } satisfies SystemPluginsData)
      : undefined,
    error: pluginsQuery.error ?? skillsQuery.error,
  };
}
