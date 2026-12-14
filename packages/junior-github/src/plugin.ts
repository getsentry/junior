/**
 * GitHub plugin runtime boundary.
 *
 * This module composes GitHub hooks, events, and credentials.
 */
import { githubGuardianContext } from "./guardian-context.js";
import { githubAccountLinks } from "./account-links.js";
import { GITHUB_BRANCH_PREFIX_ENV, branchPrefix } from "./branch-prefix.js";
import {
  GITHUB_CONFLICT_RESUME,
  GITHUB_INBOX_SUBJECTS,
  githubInboxSubjectKinds,
} from "./inbox-subjects.js";
import { githubIssueLinks, githubPullRequestLinks } from "./issue-links.js";
import { linkedGitHubLogin } from "./tool-support/attribution.js";
import { githubApi, repoPath } from "./tool-support/github-api.js";
import {
  defineJuniorPlugin,
  mergeEventMatchFields,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import {
  type GitHubAppPermissions,
  normalizePermissions,
  readGrantPermissions,
} from "./permissions.js";
import { createGitHubTools, type GitHubPluginExperiments } from "./tools.js";
import { loadGitHubStatusIncidents } from "./github-status.js";
import {
  GITHUB_COMMIT_CHECKS_TASK,
  githubCommitChecksTask,
} from "./webhooks/commit-checks-task.js";
import { createGitHubWebhookRoute } from "./webhooks/handler.js";
import { botLoginFromEmail } from "./webhooks/ownership.js";
import { runGitHubConflictChecks } from "./merge-conflict-checks/heartbeat.js";
import { resumeGitHubConflictFixes } from "./merge-conflict-checks/resume.js";
import { reconcileGitHubPullRequests } from "./pull-request-outcomes/reconcile.js";
import { wasGitHubPullRequestOpenedIn } from "./pull-request-requesters/store.js";
import {
  GITHUB_PULL_REQUEST_PATCH_TASK,
  githubPullRequestPatchTask,
} from "./pull-request-patches.js";
import { gitHubEventDeclarations } from "./events/declarations.js";
import { gitHubResourceUrl, gitHubUrlResource } from "./events/resource-url.js";
import {
  loadGitHubObjectNames,
  loadPullRequest,
  loadPullRequestConflictHistories,
  loadPullRequestConflictHistory,
  loadPullRequestStacks,
  loadPullRequestLifecycles,
  loadRepositoryFullNames,
  loadPullRequestCommitPages,
  loadPullRequestCards,
  loadPullRequestHeadFacts,
  searchOpenPullRequestMergeability,
  loadRepositoryRole,
  markPullRequestFeedbackReviewing,
} from "./webhooks/installation-requests.js";
import {
  GITHUB_DEPLOYMENT_EVENTS,
  GITHUB_DEPLOYMENT_MATCH_FIELDS,
  GITHUB_DEPLOYMENT_SOURCE_IDENTIFIER,
  GITHUB_DEPLOYMENT_SUGGESTED_EVENTS,
} from "./events/deployment.js";
import {
  GITHUB_ISSUE_MATCH_FIELDS,
  GITHUB_ISSUE_EVENTS,
  GITHUB_ISSUE_IDENTIFIER,
  GITHUB_ISSUE_SUGGESTED_EVENTS,
} from "./events/issue.js";
import {
  GITHUB_PULL_REQUEST_EVENTS,
  GITHUB_PULL_REQUEST_IDENTIFIER,
  GITHUB_PULL_REQUEST_MATCH_FIELDS,
  GITHUB_PULL_REQUEST_SUGGESTED_EVENTS,
  gitHubPullRequestEventGuidance,
  gitHubPullRequestSubscription,
  type GitHubPullRequestEventOptions,
} from "./events/pull-request.js";
import {
  GITHUB_RELEASE_EVENTS,
  GITHUB_RELEASE_MATCH_FIELDS,
  GITHUB_RELEASE_SOURCE_IDENTIFIER,
  GITHUB_RELEASE_SUGGESTED_EVENTS,
} from "./events/release.js";
import {
  GITHUB_REPOSITORY_EVENTS,
  GITHUB_REPOSITORY_IDENTIFIER,
  GITHUB_REPOSITORY_SUGGESTED_EVENTS,
} from "./events/repository.js";
import { gitHubDbSchema } from "./db/database.js";
import { classifyGitHubPullRequestCommitComposition } from "./pull-request-outcomes/commit-composition.js";
import {
  GITHUB_PULL_REQUEST_OUTCOME_TASK,
  githubPullRequestOutcomeTask,
} from "./pull-request-outcomes/apply-task.js";
import {
  GITHUB_REPOSITORY_NAME_REPAIR_TASK,
  githubRepositoryNameRepairTask,
  startGitHubRepositoryNameRepair,
} from "./repository-name-repair.js";
import {
  GITHUB_PULL_REQUEST_REQUESTER_BACKFILL_TASK,
  githubPullRequestRequesterBackfillTask,
  startGitHubPullRequestRequesterBackfill,
} from "./pull-request-requesters/backfill.js";
import {
  GITHUB_PULL_REQUEST_ACTION_BACKFILL_TASK,
  githubPullRequestActionBackfillTask,
  startGitHubPullRequestActionBackfill,
} from "./pull-request-action-backfill.js";
import {
  GITHUB_PULL_REQUEST_ACTION_SYNC_TASK,
  githubPullRequestActionSyncTask,
} from "./webhooks/pull-request-action.js";
import { githubSidebarAnnotations } from "./annotations.js";
import {
  GITHUB_ANNOTATION_NAMES_TASK,
  githubAnnotationNamesTask,
  startGitHubAnnotationNames,
} from "./annotation-names.js";
import { githubImageSource } from "./images.js";
import { listGitHubConversationWork } from "./pull-request-outcomes/conversation-work.js";
import {
  additionalActorCoauthorTrailers,
  gitHooksPath,
  prepareSandboxGit,
  setGitHooksPathEnv,
} from "./git-config.js";
import { mentionGitHubLogins } from "./login-mentions.js";
import { loadGitHubConversationTitleContext } from "./conversation-title-context.js";
import { prepareWorkspace } from "./workspace-prepare.js";
import { githubCloneCommandRedirect } from "./clone-command.js";
import { gitHooksPathOverrideRedirect } from "./hooks-path-command.js";
import {
  githubGrantForEgress,
  githubPermissionDeniedMessage,
  isGitHubGraphqlUrl,
} from "./egress-policy.js";
import { recordGitHubGraphqlSpend } from "./graphql-budget.js";
import {
  GITHUB_APP_ID_ENV,
  GITHUB_APP_PRIVATE_KEY_ENV,
  GITHUB_AUTH_TOKEN_ENV,
  GITHUB_AUTH_TOKEN_PLACEHOLDER,
  GITHUB_INSTALLATION_ID_ENV,
  createPermissionCache,
  issueGitHubCredential,
  listVerifiedUserEmails,
  normalizeScopeList,
  readEnv,
  requireEnv,
  resolveUserAccount,
} from "./credential-support.js";
import { installationResponses } from "./installation-http-cache.js";

// A failed check suite reports incidents that are open or ended in the last
// hour. Older incidents rarely explain a suite that just finished.
const CHECK_SUITE_INCIDENT_WINDOW_MS = 60 * 60 * 1000;
// A Conversation opens pull requests in few repositories.

/** Configure the built-in GitHub plugin manifest and hooks. */
export interface GitHubPluginOptions {
  /**
   * Extra OAuth `scope` values to request during GitHub App user authorization.
   *
   * GitHub App user tokens report empty scopes, so Junior treats this as a
   * local reauthorization contract only. Effective access still comes from the
   * app permissions, installation repositories, and requesting user's access.
   */
  additionalUserScopes?: string[];

  /**
   * GitHub App permissions Junior should downscope to read for
   * installation-read tokens.
   *
   * Keys may use GitHub permission names with underscores or hyphens.
   * Installation-write tokens inherit the App installation's complete
   * permission envelope. GitHub remains the source of truth for whether a
   * permission exists.
   */
  appPermissions?: GitHubAppPermissions;

  /** Environment variable containing the GitHub App id. */
  appIdEnv?: string;

  /** Opt-ins for GitHub plugin behavior that is still being tested. */
  experimental?: GitHubPluginExperiments;

  /** Environment variable containing Junior's Git committer email. */
  botEmailEnv?: string;

  /** Environment variable containing Junior's Git committer name. */
  botNameEnv?: string;

  /** Environment variable containing the GitHub App OAuth client id. */
  clientIdEnv?: string;

  /** Environment variable containing the GitHub App OAuth client secret. */
  clientSecretEnv?: string;

  /** Environment variable containing the GitHub App installation id. */
  installationIdEnv?: string;
  /** Environment variable containing the GitHub App private key. */
  privateKeyEnv?: string;
  /** App-configured pull request event behavior. */
  pullRequestEvents?: GitHubPullRequestEventOptions;
  /**
   * GitHub logins whose comments and reviews Junior trusts without a linked
   * account, such as review bots like `cursor[bot]`. Logins compare without
   * case. GitHub can give a deleted account's login to a new account, so list
   * only logins that cannot be reused, such as GitHub App bots.
   */
  trustedAuthors?: readonly string[];
}

/** Register GitHub runtime hooks for repository workflows. */
export function githubPlugin(
  options: GitHubPluginOptions = {},
): PluginRegistration {
  const botNameEnv = options.botNameEnv ?? "GITHUB_APP_BOT_NAME";
  const botEmailEnv = options.botEmailEnv ?? "GITHUB_APP_BOT_EMAIL";
  const clientIdEnv = options.clientIdEnv ?? "GITHUB_APP_CLIENT_ID";
  const clientSecretEnv = options.clientSecretEnv ?? "GITHUB_APP_CLIENT_SECRET";
  const appIdEnv = options.appIdEnv ?? GITHUB_APP_ID_ENV;
  const privateKeyEnv = options.privateKeyEnv ?? GITHUB_APP_PRIVATE_KEY_ENV;
  const installationIdEnv =
    options.installationIdEnv ?? GITHUB_INSTALLATION_ID_ENV;
  const declaredAppPermissions = normalizePermissions(options.appPermissions);
  const declaredReadPermissions = declaredAppPermissions
    ? readGrantPermissions(declaredAppPermissions)
    : undefined;
  const loadReadPermissions = createPermissionCache();
  const userScopes = normalizeScopeList(options.additionalUserScopes);
  const userScope = userScopes.length ? userScopes.join(" ") : undefined;

  return defineJuniorPlugin({
    packageName: "@sentry/junior-github",
    codeLinks: {
      change: ({ number, repository }) =>
        `https://github.com/${repository}/pull/${number}`,
      repository: (name) => `https://github.com/${name}`,
    },
    images: githubImageSource,
    inboxSubjects: githubInboxSubjectKinds,
    objectLinks: [githubAccountLinks, githubIssueLinks, githubPullRequestLinks],
    tasks: {
      [GITHUB_ANNOTATION_NAMES_TASK]: githubAnnotationNamesTask(
        async () =>
          await loadGitHubObjectNames({
            appIdEnv,
            installationIdEnv,
            privateKeyEnv,
          }),
      ),
      [GITHUB_PULL_REQUEST_ACTION_BACKFILL_TASK]:
        githubPullRequestActionBackfillTask({
          botEmail: () => readEnv(botEmailEnv),
          env: { appIdEnv, installationIdEnv, privateKeyEnv },
        }),
      [GITHUB_COMMIT_CHECKS_TASK]: githubCommitChecksTask({
        botEmail: () => readEnv(botEmailEnv),
        env: { appIdEnv, installationIdEnv, privateKeyEnv },
      }),
      [GITHUB_PULL_REQUEST_ACTION_SYNC_TASK]: githubPullRequestActionSyncTask({
        botEmail: () => readEnv(botEmailEnv),
        env: { appIdEnv, installationIdEnv, privateKeyEnv },
      }),
      [GITHUB_PULL_REQUEST_OUTCOME_TASK]: githubPullRequestOutcomeTask,
      [GITHUB_PULL_REQUEST_PATCH_TASK]: githubPullRequestPatchTask({
        loadCards: async (refs) =>
          await loadPullRequestCards(
            { appIdEnv, installationIdEnv, privateKeyEnv },
            refs,
          ),
        loadConflictHistory: async (ref) =>
          await loadPullRequestConflictHistory(
            { appIdEnv, installationIdEnv, privateKeyEnv },
            ref,
          ),
        loadHeadFacts: async (refs) =>
          await loadPullRequestHeadFacts(
            { appIdEnv, installationIdEnv, privateKeyEnv },
            refs,
          ),
        loadStacks: async (ref) =>
          await loadPullRequestStacks(
            { appIdEnv, installationIdEnv, privateKeyEnv },
            ref,
          ),
      }),
      [GITHUB_PULL_REQUEST_REQUESTER_BACKFILL_TASK]:
        githubPullRequestRequesterBackfillTask,
      [GITHUB_REPOSITORY_NAME_REPAIR_TASK]: githubRepositoryNameRepairTask(
        async () =>
          await loadRepositoryFullNames({
            appIdEnv,
            installationIdEnv,
            privateKeyEnv,
          }),
      ),
    },
    events: {
      resourceTypes: [
        {
          type: "deployment_source",
          identifier: GITHUB_DEPLOYMENT_SOURCE_IDENTIFIER,
          supportedEvents: [...GITHUB_DEPLOYMENT_EVENTS],
          suggestedEvents: [...GITHUB_DEPLOYMENT_SUGGESTED_EVENTS],
          matchFields: GITHUB_DEPLOYMENT_MATCH_FIELDS,
        },
        {
          type: "issue",
          identifier: GITHUB_ISSUE_IDENTIFIER,
          supportedEvents: [...GITHUB_ISSUE_EVENTS],
          suggestedEvents: [...GITHUB_ISSUE_SUGGESTED_EVENTS],
          matchFields: GITHUB_ISSUE_MATCH_FIELDS,
        },
        {
          type: "pull_request",
          identifier: GITHUB_PULL_REQUEST_IDENTIFIER,
          supportedEvents: [...GITHUB_PULL_REQUEST_EVENTS],
          suggestedEvents: [...GITHUB_PULL_REQUEST_SUGGESTED_EVENTS],
          matchFields: GITHUB_PULL_REQUEST_MATCH_FIELDS,
        },
        {
          type: "release_source",
          identifier: GITHUB_RELEASE_SOURCE_IDENTIFIER,
          supportedEvents: [...GITHUB_RELEASE_EVENTS],
          suggestedEvents: [...GITHUB_RELEASE_SUGGESTED_EVENTS],
          matchFields: GITHUB_RELEASE_MATCH_FIELDS,
        },
        {
          type: "repository",
          identifier: GITHUB_REPOSITORY_IDENTIFIER,
          supportedEvents: [...GITHUB_REPOSITORY_EVENTS],
          suggestedEvents: [...GITHUB_REPOSITORY_SUGGESTED_EVENTS],
          matchFields: mergeEventMatchFields(
            GITHUB_DEPLOYMENT_MATCH_FIELDS,
            GITHUB_ISSUE_MATCH_FIELDS,
            GITHUB_PULL_REQUEST_MATCH_FIELDS,
          ),
        },
      ],
      events: gitHubEventDeclarations(
        gitHubPullRequestEventGuidance(options.pullRequestEvents?.guidance),
      ),
      isEnabled: () => Boolean(readEnv("GITHUB_WEBHOOK_SECRET")),
      normalizeIdentifier: (identifier) => identifier.toLowerCase(),
      resourceForUrl: gitHubUrlResource,
      resourceUrl: gitHubResourceUrl,
    },
    manifest: {
      name: "github",
      displayName: "GitHub",
      description:
        "GitHub deployment, issue, pull request, release, and repository workflows via GitHub App",
      configKeys: ["org", "repo"],
      domains: ["api.github.com", "github.com", "uploads.github.com"],
      // Git sends no credential, so a request without one gets the GitHub
      // credential. `gh` sends the placeholder in `GITHUB_TOKEN`.
      toolsSendNoCredential: true,
      envVars: {
        [appIdEnv]: {},
        [privateKeyEnv]: {},
        [installationIdEnv]: {},
        [clientIdEnv]: {},
        [clientSecretEnv]: {},
        [botNameEnv]: { exposeToCommandEnv: true },
        [botEmailEnv]: { exposeToCommandEnv: true },
      },
      oauth: {
        clientIdEnv,
        clientSecretEnv,
        authorizeEndpoint: "https://github.com/login/oauth/authorize",
        tokenEndpoint: "https://github.com/login/oauth/access_token",
        // GitHub App user-to-server tokens always return scope: "" regardless
        // of what was requested; treat empty response scope as unreported.
        treatEmptyScopeAsUnreported: true,
        ...(userScope ? { scope: userScope } : undefined),
      },
      commandEnv: {
        [GITHUB_AUTH_TOKEN_ENV]: GITHUB_AUTH_TOKEN_PLACEHOLDER,
        GIT_COMMITTER_NAME: `\${${botNameEnv}}`,
        GIT_COMMITTER_EMAIL: `\${${botEmailEnv}}`,
      },
      target: {
        type: "repo",
        configKey: "repo",
        commandFlags: ["--repo", "-R"],
      },
      runtimeDependencies: [
        {
          type: "system",
          package: "gh",
        },
        {
          type: "system",
          package: "jq",
        },
      ],
    },
    hooks: {
      guardian: { context: githubGuardianContext },
      async threadTitleContext(ctx) {
        return await loadGitHubConversationTitleContext({
          config: ctx.config,
          log: ctx.log,
          text: ctx.text,
          loadObject: async (reference) => {
            const { collection, operation } = (
              {
                commit: {
                  collection: "commits",
                  operation: "github.commit.get",
                },
                issue: { collection: "issues", operation: "github.issue.get" },
                pull_request: {
                  collection: "pulls",
                  operation: "github.pull.get",
                },
              } as const
            )[reference.kind];
            // Read through host egress so policy, grants, and audit apply.
            const response = await githubApi(ctx.egress, {
              operation,
              path: `${repoPath(reference)}/${collection}/${encodeURIComponent(reference.id)}`,
              signal: ctx.signal,
            });
            if (!response.ok) {
              throw new Error(
                `GitHub ${reference.kind} lookup failed with HTTP ${response.status}`,
              );
            }
            return response.body;
          },
        });
      },
      threadSidebar(ctx) {
        return {
          annotationsByThreadId: Object.fromEntries(
            ctx.threadIds.flatMap((conversationId) => {
              const annotations = githubSidebarAnnotations(
                ctx.annotationsByThreadId[conversationId] ?? [],
              );
              return annotations.length > 0
                ? [[conversationId, annotations]]
                : [];
            }),
          ),
        };
      },
      formatMarkdown({ mention, text }) {
        return mentionGitHubLogins(text, (login) =>
          mention({ provider: "github", handle: login }),
        );
      },
      async inboxItemAction(ctx) {
        if (
          ctx.subject.kind !== GITHUB_INBOX_SUBJECTS.mergeConflict ||
          ctx.action !== GITHUB_CONFLICT_RESUME
        ) {
          return;
        }
        const db = gitHubDbSchema.parse(ctx.db);
        const pullRequestId = ctx.subject.id;
        // The item belongs to the Conversation that opened the pull request,
        // and the opener's row holds the pull request's id. The code index
        // holds its current name, also after a rename.
        const opened = await wasGitHubPullRequestOpenedIn(db, {
          conversationId: ctx.threadId,
          pullRequestId,
        });
        const [change] = opened
          ? await ctx.codeChanges.list({ providerIds: [pullRequestId] })
          : [];
        if (!change) {
          // Core closed the item already. The Resume starts no fix, so the
          // next conflict check asks again.
          ctx.log.warn("GitHub merge conflict Resume found no pull request", {
            conversationId: ctx.threadId,
            pullRequestId,
          });
          return;
        }
        const installationEnv = { appIdEnv, installationIdEnv, privateKeyEnv };
        await resumeGitHubConflictFixes({
          db,
          events: ctx.events,
          itemId: ctx.itemId,
          loadPullRequest: async (pullRequest) =>
            await loadPullRequest(installationEnv, pullRequest),
          loadStacks: async (pullRequest) =>
            await loadPullRequestStacks(installationEnv, pullRequest),
          log: ctx.log,
          nowMs: ctx.nowMs,
          pullRequestId,
          ref: {
            number: change.number,
            repositoryFullName: change.repository.name,
          },
          subscription: gitHubPullRequestSubscription(
            options.pullRequestEvents?.subscribeAfterCreate,
          ),
          watches: ctx.watches,
        });
      },
      async heartbeat(ctx) {
        const db = gitHubDbSchema.parse(ctx.db);
        const installationEnv = {
          appIdEnv,
          installationIdEnv,
          privateKeyEnv,
          // One run reads a repository's pages and histories with one token.
          tokens: new Map(),
        };
        await runGitHubConflictChecks({
          cache: ctx.cache,
          codeChanges: ctx.codeChanges,
          threadChanges: ctx.threadChanges,
          db,
          events: ctx.events,
          loadHistories: async (refs) =>
            await loadPullRequestConflictHistories(installationEnv, refs),
          loadStacks: async (ref) =>
            await loadPullRequestStacks(installationEnv, ref),
          log: ctx.log,
          now: new Date(ctx.nowMs),
          inboxItems: ctx.inboxItems,
          search: async (input) => {
            const login = botLoginFromEmail(requireEnv(botEmailEnv));
            if (!login) {
              throw new Error(`${botEmailEnv} is not a GitHub bot address`);
            }
            return await searchOpenPullRequestMergeability(installationEnv, {
              ...input,
              author: `app/${login.replace(/\[bot\]$/, "")}`,
            });
          },
          state: ctx.state,
        });
        await reconcileGitHubPullRequests({
          botEmail: readEnv(botEmailEnv),
          cache: ctx.cache,
          codeChanges: ctx.codeChanges,
          threadChanges: ctx.threadChanges,
          db,
          events: ctx.events,
          loadCommitPages: async (target) =>
            await loadPullRequestCommitPages(installationEnv, target),
          loadLifecycles: async (input) =>
            await loadPullRequestLifecycles(installationEnv, input),
          log: ctx.log,
          nowMs: ctx.nowMs,
          inboxItems: ctx.inboxItems,
          objectChanged: async (subject) =>
            await ctx.annotations.objectChanged(subject),
          state: ctx.state,
        });
        await startGitHubRepositoryNameRepair({
          state: ctx.state,
          tasks: ctx.tasks,
        });
        await startGitHubPullRequestRequesterBackfill({
          state: ctx.state,
          tasks: ctx.tasks,
        });
        await startGitHubAnnotationNames({
          state: ctx.state,
          tasks: ctx.tasks,
        });
        await startGitHubPullRequestActionBackfill({
          state: ctx.state,
          tasks: ctx.tasks,
        });
      },
      async unfinishedWork(ctx) {
        return await listGitHubConversationWork(ctx.codeChanges, ctx.threadIds);
      },
      routes(ctx) {
        const installationEnv = {
          appIdEnv,
          installationIdEnv,
          privateKeyEnv,
          responses: installationResponses(ctx.httpCache, () =>
            readEnv(installationIdEnv),
          ),
          tokens: new Map(),
        };
        return [
          createGitHubWebhookRoute({
            annotations: ctx.annotations,
            appIdEnv,
            botEmail: () => readEnv(botEmailEnv),
            cache: ctx.cache,
            ...(options.trustedAuthors
              ? { trustedAuthors: options.trustedAuthors }
              : undefined),
            classifyPullRequestCommits: async (pullRequest) =>
              await classifyGitHubPullRequestCommitComposition({
                botEmail: requireEnv(botEmailEnv),
                loadPage: await loadPullRequestCommitPages(
                  installationEnv,
                  pullRequest,
                ),
              }),
            codeChanges: ctx.codeChanges,
            threadChanges: ctx.threadChanges,
            db: gitHubDbSchema.parse(ctx.db),
            installationId: () => readEnv(installationIdEnv),
            loadGitHubIncidents: async () =>
              await loadGitHubStatusIncidents(
                ctx.cache,
                CHECK_SUITE_INCIDENT_WINDOW_MS,
              ),
            installationIdEnv,
            loadRepositoryRole: async (target) =>
              await loadRepositoryRole(installationEnv, ctx.cache, target),
            loadGitHubLogin: async (identityId) =>
              linkedGitHubLogin(
                (await ctx.users.readIdentity(identityId))?.user,
              ),
            findLinkedIdentityIds: async (logins) =>
              await ctx.users.findLinkedIdentityIds(logins),
            loadPullRequestConflictHistory: async (pullRequest) =>
              await loadPullRequestConflictHistory(
                installationEnv,
                pullRequest,
              ),
            loadPullRequestStacks: async (pullRequest) =>
              await loadPullRequestStacks(installationEnv, pullRequest),
            loadPullRequestCommitPages: async (pullRequest) =>
              await loadPullRequestCommitPages(installationEnv, pullRequest),
            log: ctx.log,
            markFeedbackReviewing: async (target) =>
              await markPullRequestFeedbackReviewing(installationEnv, target),
            privateKeyEnv,
            events: ctx.events,
            inboxItems: ctx.inboxItems,
            responses: installationEnv.responses,
            state: ctx.state,
            tasks: ctx.tasks,
            tokens: installationEnv.tokens,
            webhookSecret: () => readEnv("GITHUB_WEBHOOK_SECRET"),
          }),
        ];
      },
      tools() {
        return createGitHubTools(
          { appIdEnv, installationIdEnv, privateKeyEnv },
          readEnv(botEmailEnv),
          gitHubPullRequestSubscription(
            options.pullRequestEvents?.subscribeAfterCreate,
          ),
          options.experimental,
        );
      },
      workspacePrepare: prepareWorkspace,
      sandboxPrepare: prepareSandboxGit,
      async beforeToolExecute(ctx) {
        if (ctx.tool.name !== "bash") {
          return;
        }
        const command = ctx.tool.input["command"];
        if (typeof command !== "string") {
          return;
        }
        const cloneRedirect = await githubCloneCommandRedirect(command, ctx);
        if (cloneRedirect) {
          ctx.decision.redirect(cloneRedirect, {
            reason: "github_clone_in_bash",
          });
          return;
        }
        const hooksPathRedirect = gitHooksPathOverrideRedirect(command);
        if (hooksPathRedirect) {
          ctx.decision.redirect(hooksPathRedirect, {
            reason: "git_hooks_path_override",
          });
        }
      },
      // Every command run for the Actor commits as the bot, with the people
      // who asked as co-authors: bash, and core tool steps such as an
      // artifact's commit.
      async commandEnv(ctx) {
        const botName = requireEnv(botNameEnv);
        const botEmail = requireEnv(botEmailEnv);
        ctx.env.set("GIT_AUTHOR_NAME", botName);
        ctx.env.set("GIT_AUTHOR_EMAIL", botEmail);
        ctx.env.set("JUNIOR_GIT_AUTHOR_NAME", botName);
        ctx.env.set("JUNIOR_GIT_AUTHOR_EMAIL", botEmail);
        ctx.env.set("GIT_COMMITTER_NAME", botName);
        ctx.env.set("GIT_COMMITTER_EMAIL", botEmail);
        setGitHooksPathEnv(ctx.env, gitHooksPath(ctx.juniorRoot));
        if (ctx.threadId) {
          ctx.env.set(GITHUB_BRANCH_PREFIX_ENV, branchPrefix(ctx.threadId));
        }
        let currentUser;
        if (ctx.actor) {
          try {
            currentUser = (await ctx.users.resolveActor())?.user;
          } catch {
            currentUser = undefined;
          }
        }
        const actorTrailers = additionalActorCoauthorTrailers({
          actors: [...(ctx.actor ? [ctx.actor] : []), ...(ctx.actors ?? [])],
          botEmail,
          currentUser,
        });
        ctx.env.set(
          "JUNIOR_GIT_ACTOR_COAUTHOR_TRAILERS",
          actorTrailers.join("\n"),
        );
      },
      grantForEgress(ctx) {
        return githubGrantForEgress(ctx, {
          appIdEnv,
          installationIdEnv,
          privateKeyEnv,
        });
      },
      async onEgressResponse(ctx) {
        if (isGitHubGraphqlUrl(new URL(ctx.request.url))) {
          await recordGitHubGraphqlSpend(ctx);
        }
        if (ctx.response.status === 403) {
          ctx.log.warn("github.egress.upstream_forbidden", {
            "app.github.accepted_permissions":
              ctx.response.headers.get("x-accepted-github-permissions") ??
              undefined,
            "app.github.sso":
              ctx.response.headers.get("x-github-sso") ?? undefined,
          });
        }
        const message = await githubPermissionDeniedMessage(ctx);
        if (message) {
          ctx.permissionDenied(message);
        }
      },
      async resolveOAuthAccount(ctx) {
        const [account, verifiedEmails] = await Promise.all([
          resolveUserAccount(ctx.tokens),
          // Verified emails only help link the account. An email lookup
          // failure must not block the connection.
          listVerifiedUserEmails(ctx.tokens).catch((error: unknown) => {
            ctx.log.warn("github.oauth_account.emails_lookup.failed", {
              "exception.message":
                error instanceof Error ? error.message : String(error),
            });
            return [];
          }),
        ]);
        return verifiedEmails.length > 0
          ? { ...account, verifiedEmails }
          : account;
      },
      async issueCredential(ctx) {
        return await issueGitHubCredential(ctx, {
          appIdEnv,
          clientIdEnv,
          clientSecretEnv,
          installationIdEnv,
          privateKeyEnv,
          readPermissions: declaredReadPermissions
            ? { permissions: declaredReadPermissions }
            : { loadPermissions: loadReadPermissions },
          userScope,
        });
      },
    },
  });
}
