import type { ThreadReportEvent } from "@sentry/junior/api/schema";
import { viewer } from "./inbox-item-seeds";

export const MOCK_ARTIFACT_PARENT_THREAD_ID = "internal:artifact-parent-qa";
export const MOCK_ARTIFACT_THREAD_ID = "internal:artifact-thread-qa";
export const MOCK_ARTIFACT_SLUG = "seer-investigations-7kq2";

const ARTIFACT_TITLE = "Seer investigations explainer";

const MOCK_DASHBOARD_ORIGIN = "https://dashboard.invalid";

export const MOCK_ARTIFACT_BRIEF =
  "Make an interactive artifact that explains how a Seer investigation picks a winning hypothesis.\n\nWhat we found: checks gather evidence for each hypothesis, a judge step scores them against it, and the best supported one goes into the Slack write-up. Reader: an engineer who just got an investigation result.";

const artifactThreadCard = {
  plugin: "junior",
  key: `thread:${MOCK_ARTIFACT_THREAD_ID}`,
  objectType: "conversation" as const,
  label: "Artifact Thread",
  subject: { id: MOCK_ARTIFACT_SLUG, kind: "artifact_thread" },
  title: ARTIFACT_TITLE,
  url: `${MOCK_DASHBOARD_ORIGIN}/conversations/${encodeURIComponent(MOCK_ARTIFACT_THREAD_ID)}`,
};

const artifactPreviewCard = {
  plugin: "junior",
  key: `artifact-preview:${MOCK_ARTIFACT_SLUG}`,
  objectType: "web_page" as const,
  label: `dev--${MOCK_ARTIFACT_SLUG}.junior-artifacts.dev`,
  subject: { id: MOCK_ARTIFACT_SLUG, kind: "artifact_preview" },
  title: ARTIFACT_TITLE,
  url: `https://dev--${MOCK_ARTIFACT_SLUG}.junior-artifacts.dev/`,
};

function annotation<T extends object>(card: T, createdAt: string) {
  return { kind: "object" as const, ...card, createdAt, updatedAt: createdAt };
}

export function mockArtifactParentThread(nowMs: number) {
  const at = (minutes: number) =>
    new Date(nowMs - minutes * 60_000).toISOString();
  const id = MOCK_ARTIFACT_PARENT_THREAD_ID;
  const actorIdentity = { email: viewer.email, fullName: viewer.displayName };
  const events: ThreadReportEvent[] = [
    {
      seq: 0,
      createdAt: at(24),
      data: {
        type: "message",
        messageId: `${id}:question`,
        role: "user",
        actorIdentity,
        text: "How does a Seer investigation decide which hypothesis wins?",
      },
    },
    {
      seq: 1,
      createdAt: at(22),
      data: {
        type: "message",
        messageId: `${id}:answer`,
        role: "assistant",
        text: "Each check gathers evidence for one hypothesis. A judge step then scores every hypothesis against that evidence, and the best supported one goes into the Slack write-up.",
      },
    },
    {
      seq: 2,
      createdAt: at(18),
      data: {
        type: "message",
        messageId: `${id}:ask`,
        role: "user",
        actorIdentity,
        text: "Can you make an interactive artifact that explains this?",
      },
    },
    {
      seq: 3,
      createdAt: at(18),
      data: {
        type: "message",
        messageId: `${id}:started`,
        role: "assistant",
        text: "I started an artifact Thread for it, with what we found here as its brief. Message it there to change the page.",
        cards: [
          {
            kind: "object" as const,
            plugin: artifactThreadCard.plugin,
            key: artifactThreadCard.key,
          },
        ],
      },
    },
  ];
  return {
    actorIdentity,
    annotations: [annotation(artifactThreadCard, events[3]!.createdAt)],
    threadId: id,
    cumulativeDurationMs: 21_000,
    displayTitle: "Explain Seer investigations",
    events,
    isParticipant: true,
    lastProgressAt: events.at(-1)!.createdAt,
    lastSeenAt: events.at(-1)!.createdAt,
    startedAt: events[0]!.createdAt,
    surface: "internal" as const,
  };
}

export function mockArtifactThread(nowMs: number) {
  const at = (minutes: number) =>
    new Date(nowMs - minutes * 60_000).toISOString();
  const id = MOCK_ARTIFACT_THREAD_ID;
  const actorIdentity = { email: viewer.email, fullName: viewer.displayName };
  const call = (
    toolCallId: string,
    name: string,
    input: Record<string, unknown>,
    startedSeq: number,
  ) => ({
    toolCallId,
    name,
    status: "completed" as const,
    startedSeq,
    startedAt: at(17),
    input,
    output: { ok: true },
  });
  const events: ThreadReportEvent[] = [
    {
      seq: 0,
      createdAt: at(18),
      data: {
        type: "message",
        messageId: `${id}:brief`,
        role: "user",
        fromParentAgent: true,
        text: MOCK_ARTIFACT_BRIEF,
      },
    },
    {
      seq: 1,
      createdAt: at(17),
      data: {
        type: "tool_calls",
        calls: [
          call(
            "artifact-read-design",
            "readFile",
            { path: ".agents/skills/artifact-design/SKILL.md" },
            1,
          ),
          call(
            "artifact-research",
            "bash",
            {
              command:
                "rg -n 'judge' repos/seer/src/seer/investigations --glob '*.py'",
            },
            1,
          ),
          call(
            "artifact-publish-draft",
            "openArtifactPreview",
            { slug: MOCK_ARTIFACT_SLUG },
            1,
          ),
        ],
      },
    },
    {
      seq: 2,
      createdAt: at(11),
      data: {
        type: "message",
        messageId: `${id}:draft`,
        role: "assistant",
        text: "The first draft is in the preview: one investigation, from the alert to the verdict, in 6 steps. The judge step shows each hypothesis with its score.",
        cards: [
          {
            kind: "object" as const,
            plugin: artifactPreviewCard.plugin,
            key: artifactPreviewCard.key,
          },
        ],
      },
    },
    {
      seq: 3,
      createdAt: at(6),
      data: {
        type: "message",
        messageId: `${id}:change`,
        role: "user",
        actorIdentity,
        text: "Show the scores side by side as bars.",
      },
    },
    {
      seq: 4,
      createdAt: at(5),
      data: {
        type: "message",
        messageId: `${id}:changed`,
        role: "assistant",
        text: "Done. The judge step now has one bar per hypothesis, and the winner is in the accent color.",
      },
    },
  ];
  return {
    actorIdentity,
    annotations: [annotation(artifactPreviewCard, events[2]!.createdAt)],
    threadId: id,
    cumulativeDurationMs: 13 * 60_000,
    displayTitle: ARTIFACT_TITLE,
    events,
    isParticipant: true,
    kind: "artifact" as const,
    parentThreadId: MOCK_ARTIFACT_PARENT_THREAD_ID,
    lastProgressAt: events.at(-1)!.createdAt,
    lastSeenAt: events.at(-1)!.createdAt,
    startedAt: events[0]!.createdAt,
    surface: "internal" as const,
  };
}

export function mockArtifactVersions(nowMs: number, origin: string) {
  const at = (minutes: number) =>
    new Date(nowMs - minutes * 60_000).toISOString();
  return {
    canPublish: true,
    canUnpublish: true,
    draftBuildUrl: `${origin}/mock-artifact-draft.html`,
    draftRequests: [
      {
        messageId: `${MOCK_ARTIFACT_THREAD_ID}:change`,
        text: "Show the scores side by side as bars.",
      },
    ],
    draftSavedAt: at(5),
    publish: null,
    versions: [
      {
        commitSha: "3f9c2a1",
        createdAt: at(12),
        message: "First draft",
        published: true,
        request: {
          messageId: `${MOCK_ARTIFACT_THREAD_ID}:brief`,
          text: "Make an interactive artifact that explains how a Seer investigation picks a winning hypothesis.",
        },
        url: `${origin}/mock-artifact-live.html`,
      },
    ],
  };
}

export function withMockDashboardOrigin<
  T extends { annotations?: { url?: string | undefined }[] | undefined },
>(detail: T, origin: string): T {
  return {
    ...detail,
    annotations: detail.annotations?.map((annotation) =>
      annotation.url?.startsWith(MOCK_DASHBOARD_ORIGIN)
        ? {
            ...annotation,
            url: origin + annotation.url.slice(MOCK_DASHBOARD_ORIGIN.length),
          }
        : annotation,
    ),
  };
}
