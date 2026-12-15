import type {
  EventInput,
  EventPublisher,
  PluginLogger,
} from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";
import type { GitHubDb } from "../db/database.js";
import { gitHubRepoDataSchema } from "../events/scope.js";
import { listGitHubPullRequestOpeners } from "../pull-request-requesters/store.js";
import { definedValues } from "./event-targets.js";
import { isBotLogin } from "./ownership.js";
import type { GitHubPullRequestTarget } from "./pull-request-people.js";

const LOGIN_LOAD_CONCURRENCY = 5;

type Lookup = "authors" | "opener" | "openerRole";

const LOOKUPS_BY_MATCH_KEY: Record<string, Lookup[]> = {
  authors: ["authors"],
  openerEmail: ["opener"],
  openerRole: ["opener", "openerRole"],
  openerUsername: ["opener"],
};
const ALL_LOOKUPS: Lookup[] = ["authors", "opener", "openerRole"];

const lookupDataSchema = z
  .object({
    authors: z.array(z.string().min(1)).min(1).optional(),
    openerRole: z.string().min(1).optional(),
    openerUsername: z.string().min(1).optional(),
  })
  .strict();

function lookupData(
  input: z.input<typeof lookupDataSchema>,
): Record<string, unknown> {
  return lookupDataSchema.parse(definedValues(input));
}

const webhookSchema = z.object({
  repository: z.object({ full_name: z.string().min(1) }),
});

export interface GitHubRoleTarget {
  login: string;
  repositoryFullName: string;
}

interface LookupContext {
  botEmail: string | undefined;
  db: GitHubDb;
  deliveryId: string;
  loadAuthors?(target: GitHubPullRequestTarget): Promise<string[]>;
  loadGitHubLogin?:
    | ((identityId: string) => Promise<string | undefined>)
    | undefined;
  loadRole?: ((target: GitHubRoleTarget) => Promise<string>) | undefined;
  log?: Pick<PluginLogger, "error">;
  numbers: Map<string, number>;
  repositoryFullName: string;
}

function pullRequestNumbers(events: EventInput[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const event of events) {
    const number = event.data?.["pullRequest"];
    if (typeof number === "number") numbers.set(event.eventKey, number);
  }
  return numbers;
}

function logFailure(
  context: LookupContext,
  lookup: string,
  error: unknown,
): undefined {
  context.log?.error(`GitHub pull request ${lookup} lookup failed`, {
    deliveryId: context.deliveryId,
    errorType: error instanceof Error ? error.name : "UnknownError",
    repository: context.repositoryFullName,
  });
  return undefined;
}

async function withJuniorOpeners(
  context: LookupContext,
  events: EventInput[],
): Promise<EventInput[]> {
  const botNumber = (event: EventInput) => {
    const number = context.numbers.get(event.eventKey);
    return number !== undefined &&
      isBotLogin(event.data?.["openerUsername"] as string, context.botEmail)
      ? number
      : undefined;
  };
  const numbers = events.flatMap((event) => botNumber(event) ?? []);
  if (numbers.length === 0) return events;
  const openers = await listGitHubPullRequestOpeners(context.db, {
    numbers,
    repositoryFullName: context.repositoryFullName,
  });
  const logins = new Map<string, string | undefined>();
  await pLimit(LOGIN_LOAD_CONCURRENCY).map(
    [...new Set([...openers.values()].map((opener) => opener.identityId))],
    async (identityId) => {
      try {
        logins.set(identityId, await context.loadGitHubLogin?.(identityId));
      } catch (error) {
        logFailure(context, "opener", error);
      }
    },
  );
  return events.map((event) => {
    const number = botNumber(event);
    if (number === undefined) return event;
    const identityId = openers.get(number)?.identityId;
    const login = identityId ? logins.get(identityId) : undefined;
    const {
      openerEmail: _email,
      openerUsername: _login,
      ...data
    } = event.data ?? {};
    return {
      ...event,
      data: { ...data, ...lookupData({ openerUsername: login || undefined }) },
    };
  });
}

async function withRolesAndAuthors(
  context: LookupContext,
  events: EventInput[],
  lookups: Set<Lookup>,
): Promise<EventInput[]> {
  const { repositoryFullName } = context;
  const roles = new Map<string, Promise<string | undefined>>();
  const authors = new Map<number, Promise<string[] | undefined>>();
  const loadRole = lookups.has("openerRole") ? context.loadRole : undefined;
  const loadAuthors = lookups.has("authors") ? context.loadAuthors : undefined;
  if (!loadRole && !loadAuthors) return events;
  return await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One delivery's events. Lookups are shared per login and number.
    events.map(async (event) => {
      const number = context.numbers.get(event.eventKey);
      if (number === undefined) return event;
      const login = event.data?.["openerUsername"];
      if (loadRole && typeof login === "string" && !roles.has(login)) {
        roles.set(
          login,
          loadRole({ login, repositoryFullName }).catch((error: unknown) =>
            logFailure(context, "role", error),
          ),
        );
      }
      if (loadAuthors && !authors.has(number)) {
        authors.set(
          number,
          loadAuthors({ number, repositoryFullName }).catch((error: unknown) =>
            logFailure(context, "authors", error),
          ),
        );
      }
      const role =
        loadRole && typeof login === "string"
          ? await roles.get(login)
          : undefined;
      const logins = loadAuthors ? await authors.get(number) : undefined;
      if (!role && !logins?.length) return event;
      return {
        ...event,
        data: {
          ...event.data,
          ...lookupData({
            authors: logins?.length ? logins : undefined,
            openerRole: role || undefined,
          }),
        },
      };
    }),
  );
}

async function withLookups(
  context: LookupContext,
  events: EventInput[],
  lookups: Set<Lookup>,
): Promise<EventInput[]> {
  const opened = lookups.has("opener")
    ? await withJuniorOpeners(context, events)
    : events;
  return await withRolesAndAuthors(context, opened, lookups);
}

export async function withGitHubPullRequestMatchData(args: {
  body: unknown;
  botEmail: string | undefined;
  db: GitHubDb;
  deliveryId: string;
  events: EventInput[];
  hasMatch: EventPublisher["hasMatch"];
  loadAuthors?(target: GitHubPullRequestTarget): Promise<string[]>;
  loadGitHubLogin?:
    | ((identityId: string) => Promise<string | undefined>)
    | undefined;
  loadRole?: ((target: GitHubRoleTarget) => Promise<string>) | undefined;
  log?: Pick<PluginLogger, "error"> | undefined;
  neededMatchKeys: EventPublisher["neededMatchKeys"];
}): Promise<EventInput[]> {
  const parsed = webhookSchema.safeParse(args.body);
  const numbers = pullRequestNumbers(args.events);
  const pullRequestEvents = args.events.filter((event) =>
    numbers.has(event.eventKey),
  );
  if (!parsed.success || pullRequestEvents.length === 0) return args.events;
  const context: LookupContext = {
    botEmail: args.botEmail,
    db: args.db,
    deliveryId: args.deliveryId,
    ...(args.loadAuthors ? { loadAuthors: args.loadAuthors } : undefined),
    ...(args.loadGitHubLogin
      ? { loadGitHubLogin: args.loadGitHubLogin }
      : undefined),
    ...(args.loadRole ? { loadRole: args.loadRole } : undefined),
    ...(args.log ? { log: args.log } : undefined),
    numbers,
    repositoryFullName: parsed.data.repository.full_name,
  };

  const keys =
    (await args.neededMatchKeys?.({
      data: { repo: gitHubRepoDataSchema.parse(context.repositoryFullName) },
      eventTypes: [...new Set(pullRequestEvents.map((e) => e.eventType))],
      identifiers: [...new Set(pullRequestEvents.map((e) => e.identifier))],
    })) ?? [];
  const filtered = new Set(
    keys.flatMap((key) => LOOKUPS_BY_MATCH_KEY[key] ?? []),
  );
  const events =
    filtered.size > 0
      ? await withLookups(context, args.events, filtered)
      : args.events;

  const rest = new Set(ALL_LOOKUPS.filter((lookup) => !filtered.has(lookup)));
  const { hasMatch } = args;
  if (rest.size === 0 || !hasMatch) return events;
  const matchEvents = events.filter((event) => numbers.has(event.eventKey));
  if (!(await hasMatch(matchEvents))) return events;
  return await withLookups(context, events, rest);
}
