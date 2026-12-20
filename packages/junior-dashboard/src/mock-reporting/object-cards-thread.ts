import type { ObjectType } from "@sentry/junior-plugin-api";
import type { ThreadReportEvent } from "@sentry/junior/api/schema";
import { viewer } from "./inbox-item-seeds";

export const MOCK_OBJECT_CARDS_THREAD_ID = "internal:object-cards-qa";

type CardObject = {
  plugin: string;
  key: string;
  objectType: ObjectType;
  label: string;
  title?: string;
  status?: string;
  subject?: { id: string; kind: string };
  url: string;
};

const pullRequest = (number: number, title: string, status: string) => ({
  plugin: "github",
  key: `getsentry/junior#${number}`,
  objectType: "code_change" as const,
  label: `getsentry/junior#${number}`,
  title,
  status,
  url: `https://github.com/getsentry/junior/pull/${number}`,
});

const OBJECTS: CardObject[] = [
  pullRequest(5201, "Show linked work in the iOS transcript", "open"),
  pullRequest(5202, "Draw object rows for message cards", "draft"),
  pullRequest(5203, "Title bare links to linked work", "queued"),
  pullRequest(5204, "Drop the old receipt cards", "closed"),
  pullRequest(5205, "Return linked work from getConversation", "merged"),
  {
    plugin: "github",
    key: "getsentry/junior#5190",
    objectType: "task",
    label: "getsentry/junior#5190",
    title: "iOS transcript does not show pull request cards",
    status: "open",
    url: "https://github.com/getsentry/junior/issues/5190",
  },
  {
    plugin: "linear",
    key: "ENG-123",
    objectType: "task",
    label: "ENG-123",
    title: "Grow the GoCD agent pool",
    status: "closed",
    url: "https://linear.app/acme/issue/ENG-123/grow-the-gocd-agent-pool",
  },
  {
    plugin: "junior",
    key: "automation:ios-nightly",
    objectType: "automation",
    label: "Nightly iOS screenshots",
    url: "https://junior.example.com/automations/ios-nightly",
  },
  {
    plugin: "vercel",
    key: "dpl_mockIos42",
    objectType: "deployment",
    label: "junior-dashboard",
    title: "Preview for feat/ios-linked-work",
    status: "failed",
    url: "https://vercel.com/acme/junior-dashboard/dpl_mockIos42",
  },
  {
    plugin: "google",
    key: "calendar:ios-review",
    objectType: "calendar_event",
    label: "iOS design review",
    url: "https://www.google.com/calendar/event?eid=aW9zLXJldmlldyBqdW5pb3JAZXhhbXBsZS5jb20",
  },
  {
    plugin: "junior",
    key: "conversation:internal:question-qa",
    objectType: "conversation",
    label: "Pick the iOS card style",
    status: "needs input",
    url: "https://junior.example.com/conversations/internal%3Aquestion-qa",
  },
  {
    plugin: "junior",
    key: "person:morgan@example.com",
    objectType: "person",
    label: "Morgan Lee",
    url: "https://junior.example.com/people/morgan%40example.com",
  },
  {
    plugin: "google",
    key: "drive:1MockIosCardsSpec_0123456789",
    objectType: "document",
    label: "iOS object cards spec",
    url: "https://docs.google.com/document/d/1MockIosCardsSpec_0123456789/edit",
  },
  {
    plugin: "slack",
    key: "CQA456:1770021700.000200",
    objectType: "message",
    label: "#proj-ios",
    title: "Can the transcript show the PR cards too?",
    url: "https://acme.slack.com/archives/CQA456/p1770021700000200",
  },
  {
    plugin: "junior",
    key: "artifact-preview:ingest-latency-a1b2",
    objectType: "web_page",
    label: "dev--ingest-latency-a1b2.junior-artifacts.dev",
    subject: { id: "ingest-latency-a1b2", kind: "artifact_preview" },
    title: "Ingest latency",
    url: "https://dev--ingest-latency-a1b2.junior-artifacts.dev/",
  },
  {
    plugin: "web",
    key: "https://developer.apple.com/design/human-interface-guidelines/lists-and-tables",
    objectType: "web_page",
    label: "developer.apple.com",
    title: "Lists and tables",
    url: "https://developer.apple.com/design/human-interface-guidelines/lists-and-tables",
  },
  {
    plugin: "sentry",
    key: "chart:ios-crash-free",
    objectType: "chart",
    label: "Crash-free sessions",
    url: "https://acme.sentry.io/explore/discover/results/?project=12&yAxis=crash_free_rate",
  },
  {
    plugin: "sentry",
    key: "event:9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f",
    objectType: "event",
    label: "JUNIOR-IOS-7",
    title: "EXC_BAD_ACCESS in ObjectRow.body",
    status: "error",
    url: "https://acme.sentry.io/projects/junior-ios/events/9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f/",
  },
  {
    plugin: "sentry",
    key: "trace:b8c0e1b2d3f4a5b6c7d8e9f0a1b2c3d4",
    objectType: "trace",
    label: "getConversation",
    url: "https://acme.sentry.io/explore/traces/trace/b8c0e1b2d3f4a5b6c7d8e9f0a1b2c3d4/",
  },
  {
    plugin: "sentry",
    key: "release:junior-ios@1.4.0",
    objectType: "release",
    label: "junior-ios@1.4.0",
    url: "https://acme.sentry.io/releases/junior-ios%401.4.0/",
  },
  {
    plugin: "sentry",
    key: "dashboard:43",
    objectType: "dashboard",
    label: "iOS health",
    url: "https://acme.sentry.io/dashboard/43/",
  },
  {
    plugin: "sentry",
    key: "monitor:4022",
    objectType: "monitor",
    label: "Nightly screenshots",
    status: "warning",
    url: "https://acme.sentry.io/monitors/4022/",
  },
  {
    plugin: "sentry",
    key: "alert:6363565",
    objectType: "alert",
    label: "iOS crash spike",
    status: "blocked",
    url: "https://acme.sentry.io/monitors/alerts/6363565/",
  },
  {
    plugin: "example",
    key: "item:ios-build-cache",
    objectType: "item",
    label: "iOS build cache",
    url: "https://example.com/items/ios-build-cache",
  },
];

const publishedArtifact = (slug: string, title: string): CardObject => ({
  plugin: "junior",
  key: `artifact:${slug}`,
  objectType: "web_page",
  label: `${slug}.junior-artifacts.dev`,
  subject: { id: slug, kind: "artifact" },
  title,
  url: `https://${slug}.junior-artifacts.dev/`,
});

const PUBLISHED_ARTIFACTS: CardObject[] = [
  publishedArtifact("crash-free-sessions-c3d4", "Crash-free sessions"),
  publishedArtifact("build-cache-hits-e5f6", "Build cache hits"),
  publishedArtifact("ios-release-train-g7h8", "iOS release train"),
];

export function mockObjectCardsThread(nowMs: number) {
  const at = (minutes: number) =>
    new Date(nowMs - minutes * 60_000).toISOString();
  const id = MOCK_OBJECT_CARDS_THREAD_ID;
  const actorIdentity = { email: viewer.email, fullName: viewer.displayName };
  const events: ThreadReportEvent[] = [
    {
      seq: 0,
      createdAt: at(31 * 60),
      data: {
        type: "message",
        messageId: `${id}:request`,
        role: "user",
        actorIdentity,
        text: "Collect everything linked to the iOS linked work change.",
      },
    },
    {
      seq: 1,
      createdAt: at(31 * 60 - 3),
      data: {
        type: "message",
        messageId: `${id}:reply`,
        role: "assistant",
        text: "Here is all of it.",
        cards: OBJECTS.map(({ plugin, key }) => ({
          kind: "object" as const,
          plugin,
          key,
        })),
      },
    },
  ];
  return {
    actorIdentity,
    annotations: [...OBJECTS, ...PUBLISHED_ARTIFACTS].map((object) => ({
      kind: "object" as const,
      ...object,
      title: object.title ?? object.label,
      createdAt: events[1]!.createdAt,
      updatedAt: events[1]!.createdAt,
    })),
    threadId: id,
    cumulativeDurationMs: 18_000,
    displayTitle: "iOS linked work cards",
    events,
    isParticipant: true,
    lastProgressAt: events.at(-1)!.createdAt,
    lastSeenAt: events.at(-1)!.createdAt,
    startedAt: events[0]!.createdAt,
    surface: "internal" as const,
  };
}
