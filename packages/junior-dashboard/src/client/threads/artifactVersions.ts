import {
  artifactPublishedSchema,
  artifactVersionsSchema,
} from "@sentry/junior/api/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type * as z from "zod";

import { useToastManager } from "../components/ui/toast";
import { fetchDashboardJson, post } from "../http";
import { useAppendThreadMessage } from "./queries";

/** One saved version of an artifact. */
export type ArtifactVersion = z.output<
  typeof artifactVersionsSchema
>["versions"][number];

/**
 * Every artifact's versions. A Turn that publishes moves its Conversation,
 * which refreshes them.
 */
export const ARTIFACT_VERSIONS_QUERY_KEY = ["dashboard", "artifact-versions"];
// Junior commits, pushes, builds, and uploads in a Turn.
const ASKED_TIMEOUT_MS = 5 * 60_000;

/**
 * Read the saved versions of an artifact, and change which one is published.
 * Publishing new changes asks Junior in the Thread, which builds them.
 */
export function useArtifactVersions(conversationId: string, slug: string) {
  const queryClient = useQueryClient();
  const toast = useToastManager();
  const append = useAppendThreadMessage(conversationId);
  const [askedAt, setAskedAt] = useState<number>();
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
  });
  const newest = query.data?.versions[0];
  useEffect(() => {
    if (!askedAt) return undefined;
    if (newest && Date.parse(newest.createdAt) >= askedAt) {
      setAskedAt(undefined);
      return undefined;
    }
    const timer = setTimeout(
      () => setAskedAt(undefined),
      askedAt + ASKED_TIMEOUT_MS - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [askedAt, newest]);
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
  const publishChanges = async () => {
    setAskedAt(Date.now());
    try {
      // The person's click asks for it, so the message is theirs.
      await append.mutateAsync({
        idempotencyKey: crypto.randomUUID(),
        message: `Publish the latest changes of artifact ${slug}.`,
      });
    } catch {
      setAskedAt(undefined);
      toast.add({ title: "The changes didn't publish", type: "error" });
    }
  };
  return {
    busy: change.isPending || askedAt !== undefined,
    canUnpublish: query.data?.canUnpublish ?? false,
    // A failed read counts as loaded, so the panel can still edit.
    loaded: !query.isPending,
    publish: (commitSha: string) => change.mutate(commitSha),
    publishChanges,
    unpublish: () => change.mutate(null),
    versions: query.data?.versions ?? [],
  };
}
