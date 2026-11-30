Nine small functions read one value from the installed app's config through `getChatConfig()`: experiment flags, the install timezone, configuration defaults, dev trace, event embeddings, the Docker sandbox files, and the Memory settings. Because of them, every caller depended on the installed context, and `getChatConfig` and `installAppContext` cannot go away while that is true. This PR makes each of them take the app and read `app.config`.

## What changes

- These functions now take `app: Pick<AppContext, "config">` first and read `app.config`:
  - `isExperimentalFeatureEnabled(app, feature)`
  - `defaultTimezone(app)`
  - `getConfigDefaults(app)`
  - `shouldEmitDevAgentTrace(app)`
  - `isEventEmbeddingsEnabled(app)` and `eventEmbeddingModelId(app)`
  - `dockerSandboxDir(app)` and `dockerSandboxExtraCaFile(app)`
  - `memoryRegistration(app)`
- Their callers pass the app that they already have, such as `scope.app` in the tool registry or `options.app` in the user customization routes. Callers that had no app now take one, up to a place that has it. This adds `config` to some `Pick<AppContext, ...>` parameter types.
- The Docker sandbox provider passes its app to `createWorkspaceSnapshotBuilder`.
- `tests/unit/app-config.test.ts` went over the 1,000-line limit. The two `defineJuniorPlugin` validation tests move to `tests/unit/plugins/define-plugin.test.ts`.

## Ratchet pattern

The `no-host-globals` pattern names some functions that "only read one of those globals, so they are the same global under another name". After this PR, ten of those names do not read a global, so the pattern no longer names them. This PR moves seven of them to the app: `isExperimentalFeatureEnabled`, `defaultTimezone`, `getConfigDefaults`, `shouldEmitDevAgentTrace`, `isEventEmbeddingsEnabled`, `dockerSandboxExtraCaFile`, and `memoryRegistration`. The other three already took their values as parameters before this PR: `isWorkloadIdentityProvider` (an earlier PR in this stack moved it to `app.catalog`), and `isVisionEnabled` and `getConversationContextCompactionTriggerTokens` (they took the bot config on `main`). This PR does not change their code. The table shows, for each one, what it takes and reads. Neither the function nor anything that it calls in `packages/junior/src` reads `getAppContext()`, `installed`, a getter in the pattern, or a module-level `let` or `var`.

| Function | Signature | Reads | Globals it reaches |
| --- | --- | --- | --- |
| `isExperimentalFeatureEnabled` | `src/chat/experimental.ts:10`, `(app: Pick<AppContext, "config">, feature)` | `app.config.experimental` | None. It reaches only the constant `EXPERIMENTAL_FEATURE_SET` (`src/config/experimental.ts:20`). |
| `defaultTimezone` | `src/chat/identities/timezone.ts:19`, `(app: Pick<AppContext, "config">)` | `app.config.deployment.timezone` | None |
| `getConfigDefaults` | `src/chat/configuration/defaults.ts:7`, `(app: Pick<AppContext, "config">)` | `app.config.configDefaults` | None |
| `shouldEmitDevAgentTrace` | `src/chat/runtime/dev-agent-trace.ts:3`, `(app: Pick<AppContext, "config">)` | `app.config.development.enabled` | None |
| `isEventEmbeddingsEnabled` | `src/chat/conversations/event-embedding-config.ts:4`, `(app: Pick<AppContext, "config">)` | `eventEmbeddingModelId(app)`, which reads `app.config.eventEmbeddings` and `app.config.bot` (`:11`) | None |
| `dockerSandboxExtraCaFile` | `src/chat/sandbox/docker/settings.ts:28`, `(app: Pick<AppContext, "config">)` | `app.config.sandbox.docker.extraCaCertsFile` | None |
| `memoryRegistration` | `src/chat/memory/registration.ts:203`, `(app: Pick<AppContext, "config">)` | `app.config.memory`, then `createMemoryRegistration` | None |
| `isWorkloadIdentityProvider` | `src/chat/sandbox/egress/credentials.ts:92`, `(app: Pick<AppContext, "catalog">, provider: string)` | `app.catalog.getDefinition(provider)` | None |
| `isVisionEnabled` | `src/chat/slack/vision-context.ts:140`, `(bot: Pick<BotConfig, "visionModelId">)` | `bot.visionModelId` | None |
| `getConversationContextCompactionTriggerTokens` | `src/chat/services/context-budget.ts:105`, `(bot: Pick<BotConfig, "contextWindowTokens" \| "fastModelId">)` | `bot.fastModelId`, `bot.contextWindowTokens`, then the model budget tables | None |

## Ratchets

| Ratchet | Before | After |
| --- | --- | --- |
| no-host-globals | 380 | 302 |

The drop has three parts:

- The code changes remove 15 matches: the `getChatConfig()` reads and their imports.
- The pattern stops naming the seven functions that this PR moves. This removes 49 matches, which are their declarations, imports, and calls.
- The pattern stops naming the three functions that already took their values. This removes 14 matches. This is a pattern fix for work that is already done, not new removal.

## Breaking

None. The changed functions are internal to `@sentry/junior`.
