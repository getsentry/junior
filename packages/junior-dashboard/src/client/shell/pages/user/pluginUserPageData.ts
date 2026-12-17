import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import {
  pluginUserPageContentSchema,
  type PluginUserPageContent,
  type PluginUserPageLink,
} from "@sentry/junior-plugin-api";

import { deleteDashboardResource, fetchDashboardJson } from "../../../http";

export type PluginUserPageRecord = PluginUserPageContent["records"][number];
export type PluginUserPageRecordAction = NonNullable<
  PluginUserPageRecord["actions"]
>[number];

export function usePluginUserPageData(page: PluginUserPageLink) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const actionStarted = useRef(false);
  const filter = searchParams.get("filter")?.trim() ?? "";

  const query = useInfiniteQuery({
    initialPageParam: "",
    queryKey: [
      "dashboard",
      "plugin-user-page",
      page.pluginName,
      page.id,
      filter,
    ],
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (filter) params.set("filter", filter);
      if (pageParam) params.set("cursor", pageParam);
      const search = params.toString();
      return fetchDashboardJson(
        pluginUserPageContentSchema,
        `/api/user-pages/${encodeURIComponent(page.pluginName)}/${encodeURIComponent(page.id)}${search ? `?${search}` : ""}`,
        signal,
      );
    },
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    placeholderData: (previousData) => previousData,
    retry: false,
  });
  const records = useMemo(
    () => [
      ...new Map(
        (query.data?.pages ?? [])
          .flatMap((content) => content.records)
          .map((record) => [record.id, record]),
      ).values(),
    ],
    [query.data?.pages],
  );
  const action = useMutation({
    mutationFn: (recordAction: PluginUserPageRecordAction) =>
      deleteDashboardResource(recordAction.href),
    onMutate: () => ({ pluginName: page.pluginName }),
    onSuccess: async (_result, _recordAction, context) => {
      queryClient.removeQueries({
        queryKey: [
          "dashboard",
          "plugin-user-page",
          context.pluginName,
          "record",
        ],
      });
      await queryClient.invalidateQueries({
        queryKey: ["dashboard", "plugin-user-page", context.pluginName],
      });
    },
    onSettled: () => {
      actionStarted.current = false;
    },
  });

  function runAction(recordAction: PluginUserPageRecordAction) {
    if (actionStarted.current) return;
    actionStarted.current = true;
    action.mutate(recordAction);
  }

  function setFilter(value: string) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set("filter", value);
    else next.delete("filter");
    setSearchParams(next, { replace: true });
  }

  return {
    action,
    content: query.data?.pages[0],
    filter,
    query,
    records,
    runAction,
    setFilter,
  };
}
