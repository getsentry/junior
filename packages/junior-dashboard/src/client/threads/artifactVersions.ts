import {
  artifactDraftPublishSchema,
  artifactPublishedSchema,
  artifactVersionsSchema,
} from "@sentry/junior/api/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type * as z from "zod";

import { useToastManager } from "../components/ui/toast";
import { fetchDashboardJson, post } from "../http";

export type ArtifactVersion = z.output<
  typeof artifactVersionsSchema
>["versions"][number];

type ArtifactVersions = z.output<typeof artifactVersionsSchema>;

export const ARTIFACT_VERSIONS_QUERY_KEY = ["dashboard", "artifact-versions"];
const PUBLISH_POLL_MS = 2_000;

function publishing(data: ArtifactVersions | undefined): boolean {
  const status = data?.publish?.status;
  return status === "queued" || status === "running";
}

export function useArtifactVersions(slug: string) {
  const queryClient = useQueryClient();
  const toast = useToastManager();
  const queryKey = [...ARTIFACT_VERSIONS_QUERY_KEY, slug];
  const path = `/api/artifacts/${encodeURIComponent(slug)}`;
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        artifactVersionsSchema,
        `/api/artifacts/${encodeURIComponent(slug)}/versions`,
        signal,
      ),
    // oxlint-disable-next-line query-invalidation/no-refetch-interval -- A publish of the draft runs in a job that moves no Thread, so the panel polls only while it runs.
    refetchInterval: (current) =>
      publishing(current.state.data) ? PUBLISH_POLL_MS : false,
  });
  const change = useMutation({
    mutationFn: (commitSha: string | null) =>
      post(
        artifactPublishedSchema,
        commitSha
          ? `${path}/versions/${commitSha}/publish`
          : `${path}/unpublish`,
        {},
      ),
    onError: (_error, commitSha) =>
      toast.add({
        title: commitSha
          ? "The version didn't publish"
          : "The artifact didn't unpublish",
        type: "error",
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const publishDraft = useMutation({
    mutationFn: () => post(artifactDraftPublishSchema, `${path}/publish`, {}),
    onSuccess: (publish) =>
      queryClient.setQueryData<ArtifactVersions>(queryKey, (current) =>
        current ? { ...current, publish } : current,
      ),
    onError: () =>
      toast.add({ title: "The changes didn't publish", type: "error" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const refresh = useCallback(
    () =>
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: [...ARTIFACT_VERSIONS_QUERY_KEY, slug],
      }),
    [queryClient, slug],
  );
  const data = query.data;
  const failed =
    data?.publish?.status === "failed" &&
    !(
      data.draftSavedAt &&
      Date.parse(data.draftSavedAt) > Date.parse(data.publish.updatedAt)
    )
      ? data.publish.error
      : null;
  return {
    busy: change.isPending,
    canPublish: data?.canPublish ?? false,
    canUnpublish: data?.canUnpublish ?? false,
    draftBuildUrl: data?.draftBuildUrl ?? null,
    draftRequests: data?.draftRequests ?? [],
    draftSavedAt: data?.draftSavedAt ?? null,
    failed,
    loaded: !query.isPending,
    publish: (commitSha: string) => change.mutate(commitSha),
    publishChanges: () => publishDraft.mutate(),
    publishing: publishDraft.isPending || publishing(data),
    refresh,
    unpublish: () => change.mutate(null),
    versions: data?.versions ?? [],
  };
}
