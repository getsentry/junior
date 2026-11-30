# CodeQL alerts on #4832 / #4793 (js/insufficient-password-hash, 3 alerts)

Final report verdict: dismiss all 3 as false positives. They do not block the merge.

## Merge gate
- Effective rules on main: ruleset 16666903 "Default branch" only: deletion,
  non_fast_forward, pull_request (1 approval), required_status_checks
  (`ci / required` only), merge_queue. No `code_scanning` rule.
- GraphQL on #4793: `ci / required` isRequired=true, `CodeQL` isRequired=false.
- Classic branch protection: 403 (needs administration=read).

## Source
Code-scanning API returns 403 (needs security_events=read); annotations have no
paths. Reproduced locally: CodeQL CLI 2.27.6, query InsufficientPasswordHash.ql
(codeql/javascript-queries 2.5.2), DB on packages/junior at 0ce7ddb36: the same
3 alerts.
- Source: the call `createEvalOAuthAccountApp(...)` at
  tests/integration/api/connections.test.ts:73 (second source likely :175).
  SensitiveDataHeuristics.qll `maybePassword()` regex contains `oauth`, so the
  call's return value, the whole test AppContext, is classed as a password by
  the callee name alone. #4832 made the fixture return the context; before, it
  returned void.
- Shared path: connections.test.ts:73 -> :85/:86 -> authenticatedApi :28 ->
  `createJuniorApi({ app: appContext })` :36 -> src/api.ts:90.

| Alert | Rest of path | Hashed value |
|---|---|---|
| chat/egress/http-cache.ts:63 | api.ts:165 -> api/inbox-items/routes.ts:604, or api.ts:204 -> api/objects/routes.ts:27 -> resolve.ts:514 -> api/objects/resolve.ts:285-292 -> :237-251 -> chat/egress/plugin.ts:123-135 -> http-cache.ts:114-122 -> sha256 :63 | cache scope / URL + Accept, as a SHA-256 cache key |
| chat/images/ids.ts:33 | ... -> resolve.ts:286 (plugin.name) -> :257 -> ids.ts:77-83 -> :40-46 -> :29-33 | plugin name in an image-id payload, HMAC with JUNIOR_SECRET |
| chat/sandbox/snapshot/profile.ts:131 | api.ts:223 -> api/workspaces/routes.ts:111 -> :51-54 (or :147 -> chat/workspaces/store.ts:198-210 -> :44-50 -> profile.ts:153-157) -> profile.ts:98 -> :121 (rebuildEpoch) -> :134 -> sha256 :131-138 | config rebuildEpoch in a snapshot profile hash |

## Fix or dismiss
No honest type-level fix: the taint comes from the callee name, and CodeQL
carries it through property reads, so `{ app }` or a narrower type changes
nothing. Renaming the fixture is ruled out. Dismissal needs security_events
permission.
