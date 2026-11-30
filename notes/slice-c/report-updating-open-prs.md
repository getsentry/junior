<!-- PARTIAL: this is the last full print (seq 17840). The patch at 17842 changed gen-updating.py and regenerated this file, but the regenerated file was only printed in part. -->
## Updating an open PR after this merges

Code on main no longer reads app services from module getters. Each caller gets the app (`AppContext`) passed in, or a `Pick` of the fields it uses. To update an open PR, merge main, then fix the errors below. Pass `app` down from the caller. Do not add a new getter or module state.

### Removed getters

| Before | After | Note |
| --- | --- | --- |
| `getChatConfig()` | `app.config` |  |
| `getSqlExecutor()` | `app.sql` |  |
| `getDb()` | `app.sql.db()` | Call `.db()` at each use. Do not keep the result. |
| `getConversationStore()` | `app.stores.conversations` |  |
| `getConversationEventStore()` | `app.stores.events` |  |
| `getConversationMessageSearchStore()` | `app.stores.search` |  |
| `getStateAdapter()` | `app.state` |  |
| `getConnectedStateContext()` | `await app.state.connect(); app.state.redis()` |  |
| `getDefaultRedisStateAdapterFor(adapter)` | `connectedRedisStateAdapter(adapter)` | Returns `undefined` unless `adapter` is an app's state. |
| `getQueueProvider()` | `app.queue` |  |
| `getVercelConversationWorkQueue()` | `createVercelConversationWorkQueue(app)` |  |
| `getAttachmentStorage()` | `createAttachmentStorage(app.config.attachmentStorage)` |  |
| `getProductionSlackAdapter()` | `app.slackAdapter()` |  |
| `getPlugins()` | `app.plugins` |  |
| `getSlackBotToken()` | `app.config.slack.botToken` |  |
| `getSlackSigningSecret()` | `app.config.slack.signingSecret` |  |
| `getSlackClientId()` | `app.config.slack.clientId` |  |
| `getSlackClientSecret()` | `app.config.slack.clientSecret` |  |
| `getSlackReactionConfig()` | `app.config.slack.completedReactionEmoji`, `app.config.slack.processingReactionEmoji` | The `SlackReactionConfig` type is gone too. |
| `getRuntimeMetadata().version` | `app.config.deployment.commitSha` | The `RuntimeMetadata` type is gone too. |
| `getTurnLifecycle()` | `createTurnLifecycle(app)` |  |
| `getEventCatalog()` | `buildEventCatalog(app)` |  |
| `closeDb()` | `await app.close()` | Closes the app's state and SQL pool. A closed app throws on use. It does not open again. |
| `disconnectStateAdapter()` | `await app.close()` | Same as `closeDb()`. |
| `getAppContext()` in a test | `const app = useAppContext();` at describe level, then `app()` in the test | `useAppContext()` (`tests/fixtures/app-context.ts`) runs at describe level and returns a handle. Call the handle inside a test or hook to get that test's app. |
| `getAppContext() / installAppContext()` in src | Take `app` as a parameter | The last PR of the stack deletes both. |

These keep their names but now take the app first:

| Function | Before | After |
| --- | --- | --- |
| `getRegistrations` | `()` | `(app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores">)` |
| `getSandboxProvider` | `()` | `(app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">)` |
| `getConfigDefaults` | `()` | `(app: Pick<AppContext, "config">)` |
| `isExperimentalFeatureEnabled` | `(feature: ExperimentalFeature)` | `(app: Pick<AppContext, "config">, feature: ExperimentalFeature)` |
| `isEventEmbeddingsEnabled` | `()` | `(app: Pick<AppContext, "config">)` |
| `isWorkloadIdentityProvider` | `(provider: string)` | `(app: Pick<AppContext, "catalog">, provider: string)` |
| `shouldEmitDevAgentTrace` | `()` | `(app: Pick<AppContext, "config">)` |
| `dockerSandboxExtraCaFile` | `()` | `(app: Pick<AppContext, "config">)` |
| `memoryRegistration` | `()` | `(app: Pick<AppContext, "config">)` |
| `defaultTimezone` | `()` | `(app: Pick<AppContext, "config">)` |

### Renamed functions

| Before | After |
| --- | --- |
| `getTurnLifecycle()` | `createTurnLifecycle(app)` |
| `getEventCatalog()` | `buildEventCatalog(app)` |
| `sendVercelPluginTask(message, options)` | `createVercelPluginTaskSender(app)(message, options)` |
| `dockerSandboxProvider` | `createDockerSandboxProvider(app)` |
| `vercelSandboxProvider` | `createVercelSandboxProvider(app)` |
| `vercelBackgroundCompactionQueue` | `createVercelBackgroundCompactionQueue(app)` |
| `readSlackAttachmentSource` | `slackAttachmentSourceReader(app)` |
| `turnPlacementRules` | `createTurnPlacementRules(app)` |

Moved, same name and signature (paths under `packages/junior/src/`):

- `recordAgentsInstructionsUpdated`: `chat/conversations/projection.ts` → `chat/conversations/agents-instructions-events.ts`
- `estimateHistoryTokens, estimateReplacementTokens`: `chat/services/context-compaction.ts` → `chat/services/context-compaction-tokens.ts`
- `InboxItemFilters, InboxItemPosition, InboxItemWaitingPosition, InboxItemClosedPosition`: `chat/inbox-items/store.ts` → `chat/inbox-items/search-filters.ts`

Deleted with no replacement: `pluginWaitReason` (`turn-steps/auth-gate.ts`), `CoreTurnLink` (`chat/oauth-flow.ts`), `closeConversationFixture` (`tests/fixtures/conversation.ts`), `createIndependentConversationWork` (`tests/fixtures/acp-http.ts`).

### Breaking export signatures

Public exports:

| Export | Before | After |
| --- | --- | --- |
| `readUserSettings` (`@sentry/junior/api`) | `(userId: string)` | `(app: Pick<AppContext, "sql">, userId: string)` |
| `updateUserSettings` (`@sentry/junior/api`) | `(userId: string, settings: Partial<UserSettings>)` | `(app: Pick<AppContext, "sql">, userId: string, settings: Partial<UserSettings>)` |
| `resolveViewerUser` (`@sentry/junior/api`) | `(email: string)` | `(app: Pick<AppContext, "sql" | "state">, email: string)` |
| `readViewerAvatarUrl` (`@sentry/junior/api`) | `(userId: string)` | `(app: Pick<AppContext, "sql">, userId: string)` |
| `updateViewerDisplayName` (`@sentry/junior/api`) | `(userId: string, displayName: string)` | `(app: Pick<AppContext, "sql" | "state">, userId: string, displayName: string)` |
| `authenticatePersonalToken` (`@sentry/junior/api`) | `(token: string, now = new Date())` | `(app: Pick<AppContext, "sql">, token: string, now = new Date())` |
| `JuniorAppOptions.conversationWork` (`@sentry/junior`) | `ConversationWorkCallbackOptions` | `(context: AppContext) => ConversationWorkCallbackOptions` |

`createJuniorApi({ app })` is unchanged: it already took `{ app }` on main.

Route factories under `src/api/`. Each one takes `{ app }` now:

| Factory | Before | After |
| --- | --- | --- |
| `createAutomationRoutes` | `()` | `(options: { app: AppContext; })` |
| `createCacheWarmingRoutes` | `(models: WarmedModels)` | `(options: { app: Pick<AppContext, "config" | "sql" | "state">; models: WarmedModels; })` |
| `createCodeRoutes` | `()` | `(options: { app: AppContext; })` |
| `createConnectionRoutes` | `()` | `(options: { app: Pick<AppContext, "catalog" | "config" | "sql" | "state">; })` |
| `createGatewayProviderRoutes` | `(warmed: WarmedModels)` | `(options: { app: AppContext; warmed: WarmedModels; })` |
| `createImageRoutes` | `()` | `(options: { app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">; })` |
| `createInboxItemRoutes` | `(services: { delivery: InboxItemDelivery; })` | `(services: { app: AppContext; delivery: InboxItemDelivery; })` |
| `createInboxSnoozeRoutes` | `()` | `(options: { app: AppContext; })` |
| `createLocationRoutes` | `()` | `(options: { app: AppContext; })` |
| `createNotificationRoutes` | `(agentName: string)` | `(options: { agentName: string; app: AppContext; })` |
| `createObjectRoutes` | `()` | `(options: { app: AppContext; })` |
| `createPeopleRoutes` | `(options: { waitUntil: WaitUntilFn; })` | `(options: { app: AppContext; waitUntil: WaitUntilFn; })` |
| `createPersonalTokenRoutes` | `()` | `(options: { app: Pick<AppContext, "sql" | "state">; })` |
| `createSearchRoutes` | `()` | `(options: { app: AppContext; })` |
| `createServiceAccountRoutes` | `(botName: string)` | `(options: { app: Pick<AppContext, "catalog" | "config" | "state">; botName: string; })` |
| `createSpaceArchiveRoutes` | `(options: { queue: ConversationWorkQueue; })` | `(options: { app: AppContext; queue: ConversationWorkQueue; })` |
| `createSpaceConfigurationRoutes` | `()` | `(options: { app: AppContext; })` |
| `createSpaceRoutes` | `()` | `(options: { app: AppContext; })` |
| `createUserCustomizationRoutes` | `()` | `(options: { app: AppContext; })` |
| `createUserPageRoutes` | `()` | `(options: { app: AppContext; })` |
| `createWorkspaceRoutes` | `()` | `(options: { app: AppContext; })` |

The MCP tool registrars (11: `registerApiOperationTool`, `registerCreateConversationTool`, `registerGetAutomationTool`, `registerGetConversationTool`, `registerGetInboxItemTool`, `registerListConversationMessagesTool`, `registerMarkConversationReadTool`, `registerSearchAutomationsTool`, `registerSearchConversationsTool`, `registerSearchInboxItemsTool`, `registerSendMessageTool`) read `app` from `McpToolContext`, which now has an `app` field.

Internal exports: the stack changes the parameters of 1198 exported functions in `packages/junior/src`. 1028 of them only gain a first parameter, almost always `app: Pick<AppContext, …>`. The type error names the expected count. The others take `app` inside an options object, or drop a default that read a getter, as in `readObjectLinkTypes(app, plugins)`.

### What you will see

| You still have | Error | Where |
| --- | --- | --- |
| An import or call of a removed getter whose name is in the `no-host-globals` pattern (all of the removed getters above) | Both: ast-grep `no-host-globals` and TypeScript TS2305 or TS2724 | ast-grep checks only `packages/junior/src/**/*.ts`. TypeScript also checks tests and evals. |
| A removed getter in a test | TypeScript only | `tests/` is outside the ast-grep rule. |
| A call of a same-name function without `app` | TypeScript TS2554 | Everywhere. These names left the ast-grep pattern, because the functions now take the app. |
| A new getter call in a file that is in the rule's `ignores` list | `ast-grep-ignores:check` fails, because the file's match count no longer equals its baseline | `ast-grep/rules/no-host-globals-baseline.yml` |

Examples, from a probe file at the top of the stack:

```
error[no-host-globals]: Do not read an app service from a module getter or a global. Take it from the app context that the composition root builds with createAppContext, and pass it in. ...
  ┌─ packages/junior/src/zz/probe.ts:1:10
1 │ import { getDb } from "@/chat/db";

src/zz/probe.ts(1,10): error TS2305: Module '"@/chat/db"' has no exported member 'getDb'.
src/zz/probe.ts(2,10): error TS2724: '"@/chat/config"' has no exported member named 'getChatConfig'. Did you mean 'ChatConfig'?
src/zz/probe.ts(14,3): error TS2554: Expected 1 arguments, but got 0.        // defaultTimezone()
src/zz/probe.ts(15,9): error TS2554: Expected 2 arguments, but got 1.        // readUserSettings("u1")
```

You get TS2304 "Cannot find name" only after you delete the import and keep the call.

### Open PRs that touch the same files

Open PRs in getsentry/junior by authors other than sentry-junior, compared with the files that this PR changes. GitHub's file lists, read when this body was written.

| PR | Author | Draft | Shared files |
| --- | --- | --- | --- |
| getsentry/junior#361 | yezz123 | no | 22 of 108 |
| getsentry/junior#2029 | BYK | yes | 21 of 90 |
| getsentry/junior#2050 | BYK | yes | 15 of 52 |
| getsentry/junior#2032 | dcramer | yes | `src/chat/task-execution/state.ts`, `src/chat/task-execution/store.ts`, `tests/component/task-execution/conversation-work.test.ts` |
| getsentry/junior#2251 | spalmurray | yes | `src/chat/agent/tools.ts`, `src/chat/services/mcp-auth-orchestration.ts`, `tests/component/auth/mcp-jwt-bearer-auth.test.ts` |
| getsentry/junior#3503 | sentry | no | `src/chat/event-automations/store.ts`, `src/chat/events/app-publisher.ts`, `src/chat/events/store.ts` |
| getsentry/junior#3897 | Zen-cronic | no | `packages/junior-dashboard/src/app.ts`, `packages/junior-dashboard/tests/dashboard-shell-routes.test.ts`, `src/dashboard-routes.ts` |
| getsentry/junior#1664 | sentry | no | `src/chat/sandbox/session.ts`, `tests/component/task-execution/conversation-work.test.ts` |
| getsentry/junior#2042 | dcramer | yes | `src/chat/tools/web/search.ts`, `tests/unit/web/web-search.test.ts` |
| getsentry/junior#2205 | sentry | no | `src/chat/sandbox/snapshot/workspace.ts` |
| getsentry/junior#2776 | sentry | no | `tests/integration/tools/load-attachment.test.ts` |
| getsentry/junior#3456 | sentry | no | `src/api/objects/resolve.ts` |

