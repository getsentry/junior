import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  threadLeaveResponseSchema,
  updateThreadResponseSchema,
  spaceListSchema,
  spaceSchema,
  type SpaceReport,
  type SpaceKind,
  type SpaceVisibilityReport,
} from "@sentry/junior/api/schema";

import { invalidateThreadFeeds } from "../threads/threadFeedCache";
import { threadDetailQueryKey, type ThreadSnapshot } from "../threads/queries";
import { del, fetchDashboardJson, patch, post } from "../http";
import { invalidateInboxItemCollections } from "../inbox/queries";

const spacesKey = ["dashboard", "spaces"] as const;
const memberSpacesKey = [...spacesKey, "member"] as const;
const spaceKey = (spaceId: string | undefined) =>
  [...spacesKey, "space", spaceId] as const;

const spaceApiPath = (spaceId: string) =>
  `/api/spaces/${encodeURIComponent(spaceId)}`;

export function useMemberSpacesData(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: memberSpacesKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(spaceListSchema, "/api/spaces", signal),
    retry: false,
  });
}

export function invalidateMemberSpaces(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: memberSpacesKey });
}

function invalidateSpaceDetails(queryClient: QueryClient, spaceId: string) {
  return queryClient
    .getQueriesData<ThreadSnapshot | undefined>({
      queryKey: ["conversation"],
    })
    .filter(
      ([queryKey, detail]) =>
        queryKey[2] === "detail" && detail?.space?.id === spaceId,
    )
    .map(([queryKey]) =>
      queryClient.invalidateQueries({ queryKey, exact: true }),
    );
}

export function useSpaceData(spaceId: string | undefined) {
  return useQuery({
    enabled: Boolean(spaceId),
    queryKey: spaceKey(spaceId),
    queryFn: ({ signal }) =>
      fetchDashboardJson(spaceSchema, spaceApiPath(spaceId!), signal),
    retry: false,
  });
}

function storeSpace(queryClient: QueryClient, space: SpaceReport) {
  queryClient.setQueryData(spaceKey(space.id), space);
  return queryClient.invalidateQueries({ queryKey: memberSpacesKey });
}

export function useCreateSpace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      instructions: string | null;
      name: string;
      kind: SpaceKind;
      visibility: SpaceVisibilityReport;
    }) => post(spaceSchema, "/api/spaces", body),
    onSuccess: (space) => storeSpace(queryClient, space),
  });
}

export function useUpdateSpace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      spaceId,
      ...body
    }: {
      instructions?: string | null;
      name: string;
      spaceId: string;
    }) => patch(spaceSchema, spaceApiPath(spaceId), body),
    onSuccess: (space) =>
      Promise.all([
        storeSpace(queryClient, space),
        invalidateThreadFeeds(queryClient),
        ...invalidateSpaceDetails(queryClient, space.id),
      ]),
  });
}

export function useLeaveSpace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (space: SpaceReport) =>
      del(
        threadLeaveResponseSchema,
        `/api/threads/${encodeURIComponent(space.rootThreadId)}/participants/me`,
      ),
    onSuccess: (_left, space) => {
      const leadId = space.rootThreadId;
      if (space.visibility === "private") {
        queryClient.removeQueries({ queryKey: spaceKey(space.id) });
        queryClient.removeQueries({
          queryKey: threadDetailQueryKey(leadId),
        });
        for (const [queryKey, detail] of queryClient.getQueriesData<
          ThreadSnapshot | undefined
        >({ queryKey: ["conversation"] })) {
          if (queryKey[2] === "detail" && detail?.space?.id === space.id) {
            queryClient.removeQueries({ queryKey, exact: true });
          }
        }
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: memberSpacesKey }),
          invalidateThreadFeeds(queryClient),
          invalidateInboxItemCollections(queryClient),
        ]);
      }
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: spaceKey(space.id) }),
        queryClient.invalidateQueries({ queryKey: memberSpacesKey }),
        queryClient.invalidateQueries({
          queryKey: threadDetailQueryKey(leadId),
        }),
        invalidateThreadFeeds(queryClient),
      ]);
    },
  });
}

export function useArchiveSpace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      archived,
      spaceId,
    }: {
      archived: boolean;
      spaceId: string;
    }) => patch(spaceSchema, `${spaceApiPath(spaceId)}/archive`, { archived }),
    onSuccess: (space) =>
      Promise.all([
        storeSpace(queryClient, space),
        invalidateThreadFeeds(queryClient),
        ...invalidateSpaceDetails(queryClient, space.id),
      ]),
  });
}

export function useMoveThreadToSpace(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (spaceId: string | null) =>
      patch(
        updateThreadResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}`,
        { spaceId },
      ),
    onSuccess: () =>
      Promise.all([
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
        queryClient.invalidateQueries({
          queryKey: threadDetailQueryKey(threadId),
        }),
      ]),
  });
}
