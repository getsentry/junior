import type {
  EventInput,
  EventPerson,
  EventPublisher,
  PluginLogger,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

const PEOPLE_EVENTS = new Set([
  "pull_request.review.approved",
  "pull_request.merged",
]);
const MAX_PEOPLE = 20;
const PAGE_SIZE = 100;
const MAX_PAGES = 3;
const CO_AUTHOR_TRAILER = /^co-authored-by:[^<\n]*<([^>\s]+@[^>\s]+)>\s*$/gim;
const GITHUB_NOREPLY_EMAIL =
  /^(?:\d+\+)?(?<login>[^@+]+)@users\.noreply\.github\.com$/i;

const webhookSchema = z.object({
  pull_request: z.object({
    assignees: z.array(z.object({ login: z.string().min(1) })).nullish(),
    number: z.number(),
    user: z.object({ login: z.string().min(1) }).nullish(),
  }),
  repository: z.object({ full_name: z.string().min(1) }),
});

const commitPageSchema = z.array(
  z.object({
    author: z.object({ login: z.string().min(1) }).nullish(),
    commit: z.object({ message: z.string() }),
  }),
);

export interface GitHubPullRequestTarget {
  number: number;
  repositoryFullName: string;
}

export interface GitHubPullRequestPeopleTarget extends GitHubPullRequestTarget {
  logins: string[];
}

export type GitHubCommitPageLoader = (
  page: number,
  perPage: number,
) => Promise<unknown>;

export function shareCommitPages(
  load: (target: GitHubPullRequestTarget) => Promise<GitHubCommitPageLoader>,
): (target: GitHubPullRequestTarget) => GitHubCommitPageLoader {
  const loaders = new Map<string, Promise<GitHubCommitPageLoader>>();
  const pages = new Map<string, Promise<unknown>>();
  return (target) => async (page, perPage) => {
    const pullRequest = `${target.repositoryFullName.toLowerCase()}#${target.number}`;
    const key = `${pullRequest}:${page}:${perPage}`;
    let result = pages.get(key);
    if (!result) {
      let loader = loaders.get(pullRequest);
      if (!loader) {
        loader = load(target);
        loaders.set(pullRequest, loader);
      }
      result = loader.then((loadPage) => loadPage(page, perPage));
      pages.set(key, result);
    }
    return await result;
  };
}

async function forEachCommit(
  loadPage: GitHubCommitPageLoader,
  visit: (commit: { coAuthorEmails: string[]; login?: string }) => void,
): Promise<void> {
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Stop paging at the first short page.
    const commits = commitPageSchema.parse(await loadPage(page, PAGE_SIZE));
    for (const commit of commits) {
      visit({
        coAuthorEmails: [
          ...commit.commit.message.matchAll(CO_AUTHOR_TRAILER),
        ].map((match) => match[1]!),
        ...(commit.author ? { login: commit.author.login } : undefined),
      });
    }
    if (commits.length < PAGE_SIZE) break;
  }
}

function noreplyLogin(email: string): string | undefined {
  return GITHUB_NOREPLY_EMAIL.exec(email)?.groups?.["login"];
}

export async function loadGitHubPullRequestPeople(args: {
  logins: readonly string[];
  loadPage: GitHubCommitPageLoader;
}): Promise<EventPerson[]> {
  const people = new Map<string, EventPerson>();
  const addLogin = (login: string) => {
    if (/\[bot\]$/i.test(login)) return;
    const key = `github:${login.toLowerCase()}`;
    if (!people.has(key))
      people.set(key, { provider: "github", handle: login });
  };
  const addEmail = (value: string) => {
    const login = noreplyLogin(value);
    if (login) return addLogin(login);
    const email = value.toLowerCase();
    if (!people.has(`email:${email}`)) {
      people.set(`email:${email}`, { email });
    }
  };

  for (const login of args.logins) addLogin(login);
  await forEachCommit(args.loadPage, (commit) => {
    if (commit.login) addLogin(commit.login);
    for (const email of commit.coAuthorEmails) addEmail(email);
  });
  return [...people.values()].slice(0, MAX_PEOPLE);
}

export async function loadGitHubPullRequestAuthors(args: {
  loadPage: GitHubCommitPageLoader;
}): Promise<string[]> {
  const authors = new Map<string, string>();
  const add = (login: string | undefined) => {
    if (login && !authors.has(login.toLowerCase())) {
      authors.set(login.toLowerCase(), login);
    }
  };
  await forEachCommit(args.loadPage, (commit) => {
    add(commit.login);
    for (const email of commit.coAuthorEmails) {
      add(noreplyLogin(email));
    }
  });
  return [...authors.values()].slice(0, MAX_PEOPLE);
}

export async function withGitHubPullRequestPeople(args: {
  body: unknown;
  deliveryId: string;
  events: EventInput[];
  hasMatch: EventPublisher["hasMatch"];
  load?(target: GitHubPullRequestPeopleTarget): Promise<EventPerson[]>;
  log?: Pick<PluginLogger, "error"> | undefined;
}): Promise<EventInput[]> {
  const { hasMatch } = args;
  const peopleEvents = args.events.filter((event) =>
    PEOPLE_EVENTS.has(event.eventType),
  );
  const parsed = webhookSchema.safeParse(args.body);
  if (peopleEvents.length === 0 || !hasMatch || !args.load || !parsed.success) {
    return args.events;
  }
  if (!(await hasMatch(peopleEvents))) return args.events;

  const { pull_request: pullRequest, repository } = parsed.data;
  const target = {
    logins: [
      ...(pullRequest.user ? [pullRequest.user.login] : []),
      ...(pullRequest.assignees ?? []).map((assignee) => assignee.login),
    ],
    number: pullRequest.number,
    repositoryFullName: repository.full_name,
  };
  let people: EventPerson[];
  try {
    people = await args.load(target);
  } catch (error) {
    args.log?.error("GitHub pull request people lookup failed", {
      deliveryId: args.deliveryId,
      errorType: error instanceof Error ? error.name : "UnknownError",
      number: target.number,
      repository: target.repositoryFullName,
    });
    return args.events;
  }
  if (people.length === 0) return args.events;
  return args.events.map((event) =>
    PEOPLE_EVENTS.has(event.eventType) ? { ...event, people } : event,
  );
}
