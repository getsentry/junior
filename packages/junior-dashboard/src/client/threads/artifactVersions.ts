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

/** One saved version of an artifact. */
export type ArtifactVersion = z.output<
  typeof artifactVersionsSchema
>["versions"][number];

type ArtifactVersions = z.output<typeof artifactVersionsSchema>;

/**
 * Every artifact's versions. A Turn that publishes or saves a draft moves its
 * Thread, which refreshes them.
 */
export const ARTIFACT_VERSIONS_QUERY_KEY = ["dashboard", "artifact-versions"];
// A publish of the draft takes about a minute.
const PUBLISH_POLL_MS = 2_000;

function publishing(data: ArtifactVersions | undefined): boolean {
  const status = data?.publish?.status;
  return status === "queued" || status === "running";
}

/**
 * Read the saved versions of an artifact, and change which one is published.
 * Publishing the draft runs on the server, as the viewer.
 */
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
    // A draft saved after the failure has changes that may fix it.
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
    /** The newest draft build, or null when the draft has none yet. */
    draftBuildUrl: data?.draftBuildUrl ?? null,
    /** When the unpublished changes were saved, or null for none. */
    draftSavedAt: data?.draftSavedAt ?? null,
    /** Why the last publish of the changes failed, while it still applies. */
    failed,
    // A failed read counts as loaded, so the panel can still edit.
    loaded: !query.isPending,
    publish: (commitSha: string) => change.mutate(commitSha),
    publishChanges: () => publishDraft.mutate(),
    publishing: publishDraft.isPending || publishing(data),
    /** Read the versions again, such as for a newer draft build. */
    refresh,
    unpublish: () => change.mutate(null),
    versions: data?.versions ?? [],
  };
}
