import {
  OBJECT_FACTS_MAX_BYTES,
  objectFactsBytes,
  type ObjectAnnotation,
  type ObjectFacts,
} from "@sentry/junior-plugin-api";
import { lexer, walkTokens } from "marked";
import { type DefaultTreeAdapterMap, parseFragment } from "parse5";
import * as z from "zod";

const person = z.object({ login: z.string() });
const responseSchema = z.object({
  body: z.string().nullable().optional(),
  user: person.nullable().optional(),
  requested_reviewers: z.array(person).optional(),
  approved_by: z.array(person).optional(),
  assignees: z.array(person).optional(),
  labels: z
    .array(z.union([z.string(), z.object({ name: z.string() })]))
    .optional(),
  head: z.object({ ref: z.string() }).optional(),
  base: z.object({ ref: z.string() }).optional(),
  mergeable: z
    .union([z.boolean(), z.literal("pending")])
    .nullable()
    .optional(),
  checks: z
    .union([
      z.object({ passed: z.number(), failed: z.number(), pending: z.number() }),
      z.literal("pending"),
    ])
    .optional(),
  review: z
    .enum(["approved", "changes_requested", "required"])
    .nullable()
    .optional(),
  state: z.string().optional(),
  changed_files: z.number().int().nonnegative().optional(),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  updated_at: z.iso.datetime({ offset: true }).optional(),
});
const short = (value: string | undefined) => {
  const text = value?.trim();
  return text ? (text.length > 64 ? `${text.slice(0, 63)}…` : text) : undefined;
};

const logins = (people: Array<{ login: string }> | undefined) =>
  people
    ?.slice(0, 5)
    .map((user) => short(user.login)!)
    .filter(Boolean);

function visibleBody(body: string | null | undefined): string {
  let text = (body ?? "").replace(
    /<!-- junior-(session-footer|request-attribution):start -->[\s\S]*?<!-- junior-\1:end -->/g,
    "",
  );
  while (text.includes("<!--")) {
    text = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  }
  return text.trim();
}

function description(body: string | null | undefined): string | undefined {
  const text = visibleBody(body);
  if (!text) return undefined;
  return text.length > 4000 ? `${text.slice(0, 3999)}…` : text;
}

type HtmlNode =
  | DefaultTreeAdapterMap["parentNode"]
  | DefaultTreeAdapterMap["childNode"];

function htmlImageSources(html: string): string[] {
  const sources: string[] = [];
  const visit = (node: HtmlNode) => {
    if ("tagName" in node && node.tagName === "img") {
      const src = node.attrs.find((attr) => attr.name === "src")?.value;
      if (src) sources.push(src);
    }
    if ("childNodes" in node) for (const child of node.childNodes) visit(child);
    if ("content" in node) visit(node.content);
  };
  visit(parseFragment(html));
  return sources;
}

const GITHUB_ATTACHMENT_PATH = /^\/user-attachments\/assets\/[0-9a-f-]{36}$/i;

export function githubImageKind(
  url: URL,
): "attachment" | "public_image" | undefined {
  if (url.username || url.password || url.href.length > 512) return undefined;
  if (
    url.origin === "https://github.com" &&
    !url.search &&
    GITHUB_ATTACHMENT_PATH.test(url.pathname)
  ) {
    return "attachment";
  }
  const baseUrl = process.env["JUNIOR_BASE_URL"]?.trim().replace(/\/+$/, "");
  if (!baseUrl || !URL.canParse(baseUrl)) return undefined;
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const isPublicImage = ["/public/files/", "/public/artifacts/"].some(
    (path) => {
      const prefix = new URL(`${baseUrl}${path}`);
      return (
        url.origin === prefix.origin &&
        url.pathname.length > prefix.pathname.length &&
        url.pathname.startsWith(prefix.pathname)
      );
    },
  );
  return isPublicImage ? "public_image" : undefined;
}

function previewImageUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return githubImageKind(url) ? url.href : undefined;
}

export function githubPreviewImageUrls(
  body: string | null | undefined,
): string[] {
  const sources: string[] = [];
  void walkTokens(lexer(visibleBody(body), { gfm: true }), (token) => {
    // oxlint-disable-next-line typescript/no-unsafe-argument
    if (token.type === "image") sources.push(token.href);
    if (token.type === "html") sources.push(...htmlImageSources(token.raw));
  });
  return [
    ...new Set(
      sources
        .map(previewImageUrl)
        .filter((url): url is string => url !== undefined),
    ),
  ];
}

export type CodeChangeFacts = Extract<ObjectFacts, { type: "code_change" }>;

export function withGitHubPreviewImages(
  facts: Omit<CodeChangeFacts, "previewImageUrls">,
  urls: readonly string[],
): CodeChangeFacts {
  let bytes = objectFactsBytes(facts) + ',"previewImageUrls":[]'.length;
  const previewImageUrls: string[] = [];
  for (const url of urls) {
    bytes += JSON.stringify(url).length + (previewImageUrls.length ? 1 : 0);
    if (bytes > OBJECT_FACTS_MAX_BYTES) break;
    previewImageUrls.push(url);
  }
  return previewImageUrls.length > 0 ? { ...facts, previewImageUrls } : facts;
}

export function githubObjectFacts(
  type: "task" | "code_change",
  response: unknown,
): Pick<ObjectAnnotation, "facts" | "sourceUpdatedAt" | "description"> {
  const data = responseSchema.parse(response);
  const result: Pick<
    ObjectAnnotation,
    "facts" | "sourceUpdatedAt" | "description"
  > = {
    sourceUpdatedAt: data.updated_at,
    description: description(data.body),
    facts:
      type === "code_change"
        ? withGitHubPreviewImages(
            {
              type,
              author: short(data.user?.login),
              reviewers: logins(data.requested_reviewers),
              approvers: logins(data.approved_by),
              assignees: logins(data.assignees),
              review: data.review ?? undefined,
              sourceBranch: short(data.head?.ref),
              targetBranch: short(data.base?.ref),
              mergeable:
                data.state === "open"
                  ? (data.mergeable ?? undefined)
                  : undefined,
              checks: data.state === "open" ? data.checks : undefined,
              changedFiles: data.changed_files,
              additions: data.additions,
              deletions: data.deletions,
            },
            githubPreviewImageUrls(data.body),
          )
        : {
            type,
            assignees: logins(data.assignees),
            labels: data.labels
              ?.slice(0, 5)
              .map((label) =>
                short(typeof label === "string" ? label : label.name)!,
              )
              .filter(Boolean),
          },
  };
  return result;
}
