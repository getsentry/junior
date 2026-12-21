import {
  CACHE_LOAD_TIMEOUT_MS,
  eventInputSchema,
  type EventAuthor,
  type EventInput,
  type EventPublisher,
  type PluginCache,
  type PluginLogger,
  type PluginStartedTaskDefinition,
  type PluginTaskStarter,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  GitHubRequestError,
  issueInstallationToken,
} from "../credential-support.js";
import { VERIFIED_DOMAIN_EMAILS } from "../graphql-documents.js";
import { githubGraphqlRequest } from "./graphql-request.js";
import type { GitHubInstallationEnv } from "./installation-requests.js";

export const GITHUB_AUTHORED_EVENTS_TASK = "publishAuthoredEvents";

const FOUND_TTL_MS = 60 * 60 * 1000;
const MISSING_TTL_MS = 5 * 60 * 1000;

export interface GitHubAuthorTarget {
  id: string;
  login: string;
  organization: string;
}

const verifiedEmailsSchema = z.object({
  data: z.object({
    user: z
      .object({
        databaseId: z.number(),
        organizationVerifiedDomainEmails: z.array(z.string()).nullable(),
      })
      .nullable(),
  }),
  errors: z
    .array(z.object({ message: z.string(), type: z.string().optional() }))
    .optional(),
});

function lacksMembersPermission(error: unknown): boolean {
  return (
    error instanceof GitHubRequestError &&
    (error.status === 403 || error.status === 422)
  );
}

async function readVerifiedEmails(
  env: GitHubInstallationEnv,
  target: GitHubAuthorTarget,
  log: Pick<PluginLogger, "warn"> | undefined,
): Promise<string[]> {
  const noPermission = () => {
    log?.warn("github.author_emails.members_permission_missing", {
      "app.github.organization": target.organization,
    });
    return [];
  };
  const signal = AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS);
  let token: string;
  try {
    ({ token } = await issueInstallationToken({
      ...env,
      permissions: { members: "read" },
      signal,
    }));
  } catch (error) {
    if (lacksMembersPermission(error)) return noPermission();
    throw error;
  }
  const { data, errors } = verifiedEmailsSchema.parse(
    await githubGraphqlRequest({
      body: {
        ...VERIFIED_DOMAIN_EMAILS,
        variables: { login: target.login, organization: target.organization },
      },
      signal,
      token,
    }),
  );
  if (errors?.some((error) => error.type === "FORBIDDEN")) {
    return noPermission();
  }
  if (errors?.some((error) => error.type !== "NOT_FOUND")) {
    throw new Error(
      `GitHub verified email lookup failed: ${errors.map((error) => error.message).join("; ")}`,
    );
  }
  return data.user && String(data.user.databaseId) === target.id
    ? (data.user.organizationVerifiedDomainEmails ?? [])
    : [];
}

export async function loadGitHubVerifiedEmails(
  env: GitHubInstallationEnv,
  cache: PluginCache,
  target: GitHubAuthorTarget,
  log?: Pick<PluginLogger, "warn">,
): Promise<string[]> {
  return await cache.getOrLoad<string[]>(
    `author-emails:${target.organization.toLowerCase()}:${target.id}`,
    async () => {
      const value = await readVerifiedEmails(env, target, log);
      return { value, ttlMs: value.length > 0 ? FOUND_TTL_MS : MISSING_TTL_MS };
    },
  );
}

function authorTarget(
  event: EventInput,
  author: EventAuthor | undefined,
): GitHubAuthorTarget | undefined {
  const organization = z.string().safeParse(event.data?.["repo"]).data;
  if (!author?.subjectId || author.bot || author.trusted || !organization) {
    return undefined;
  }
  return {
    id: author.subjectId,
    login: author.handle,
    organization: organization.split("/")[0]!,
  };
}

export async function withGitHubAuthorEmails(args: {
  events: EventInput[];
  hasMatch: EventPublisher["hasMatch"];
  load(target: GitHubAuthorTarget): Promise<string[]>;
}): Promise<EventInput[]> {
  const authored = args.events.filter(
    (event) =>
      authorTarget(event, event.author) ?? authorTarget(event, event.openedBy),
  );
  if (
    authored.length === 0 ||
    (args.hasMatch && !(await args.hasMatch(authored)))
  ) {
    return args.events;
  }
  const withEmails = async (
    event: EventInput,
    author: EventAuthor | undefined,
  ) => {
    const target = authorTarget(event, author);
    const verifiedEmails = target ? await args.load(target) : [];
    return author && verifiedEmails.length > 0
      ? { ...author, verifiedEmails }
      : author;
  };
  return await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One delivery names at most two accounts, and the cache shares the reads.
    args.events.map(async (event) => {
      const [author, openedBy] = await Promise.all([
        withEmails(event, event.author),
        withEmails(event, event.openedBy),
      ]);
      return {
        ...event,
        ...(author ? { author } : undefined),
        ...(openedBy ? { openedBy } : undefined),
      };
    }),
  );
}

const payloadSchema = z.object({ events: z.array(eventInputSchema) }).strict();

export async function startGitHubAuthoredEvents(args: {
  deliveryId: string;
  events: EventInput[];
  tasks: PluginTaskStarter;
}): Promise<void> {
  await args.tasks.start({
    key: `authored-events:${args.deliveryId}`,
    name: GITHUB_AUTHORED_EVENTS_TASK,
    payload: { events: args.events },
  });
}

export function githubAuthoredEventsTask(options: {
  env: Omit<GitHubInstallationEnv, "responses" | "tokens">;
}): PluginStartedTaskDefinition<typeof payloadSchema> {
  return {
    payload: payloadSchema,
    async run(ctx) {
      const events = await withGitHubAuthorEmails({
        events: ctx.payload.events,
        hasMatch: ctx.events.hasMatch,
        load: async (target) =>
          await loadGitHubVerifiedEmails(
            { ...options.env, tokens: new Map() },
            ctx.cache,
            target,
            ctx.log,
          ),
      });
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- Publish in delivery order.
        await ctx.events.publish(event);
      }
    },
  };
}
