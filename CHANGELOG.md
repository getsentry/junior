# Changelog

## 0.366.0

### New Features ✨

#### Notifications

- Let people turn off reply pushes by @armcknight with @sentry-junior in [#6011](https://github.com/getsentry/junior/pull/6011)
- Push a failed Turn to the person who started it by @armcknight with @sentry-junior in [#6035](https://github.com/getsentry/junior/pull/6035)

#### Other

- (trust) Limit an app to specific people with allowedEmails by @markatsentry with @sentry-junior in [#6181](https://github.com/getsentry/junior/pull/6181)

### Documentation 📚

- (design) Remove the closed Automation alert push gap by @armcknight with @sentry-junior in [#6030](https://github.com/getsentry/junior/pull/6030)

### Internal Changes 🔧

#### iOS

- Render SwiftUI previews to snapshots by @armcknight with @sentry-junior in [#6029](https://github.com/getsentry/junior/pull/6029)
- Cancel the duplicate iOS run when a stacked PR opens by @armcknight with @sentry-junior in [#6173](https://github.com/getsentry/junior/pull/6173)

## 0.365.0

### New Features ✨

- (linear) Publish an event when an issue is assigned by @vgrozdanic with @sentry-junior in [#6169](https://github.com/getsentry/junior/pull/6169)

### Bug Fixes 🐛

- (artifacts) Link replies to the published artifact, not its dev server by @thomasjiangcy with @sentry-junior in [#6167](https://github.com/getsentry/junior/pull/6167)
- (automations) Report a job that cannot run as blocked by @BYK with @sentry-junior in [#6147](https://github.com/getsentry/junior/pull/6147)
- (codemode) Count a script as one tool call toward the Turn limit by @thomasjiangcy with @sentry-junior in [#6168](https://github.com/getsentry/junior/pull/6168)
- (sandbox) Check unpushed work fast enough for large repositories by @BYK with @sentry-junior in [#6154](https://github.com/getsentry/junior/pull/6154)
- (telemetry) Drop Hono middleware spans by @BYK with @sentry-junior in [#6151](https://github.com/getsentry/junior/pull/6151)

### Internal Changes 🔧

#### Evals

- Stop eval sandboxes after two minutes by @BYK with @sentry-junior in [#6153](https://github.com/getsentry/junior/pull/6153)
- Give the keep-local eval a GitHub remote by @BYK with @sentry-junior in [#6148](https://github.com/getsentry/junior/pull/6148)

#### Junior

- Remove redundant unit tests and the dead code they kept by @thomasjiangcy with @sentry-junior in [#6141](https://github.com/getsentry/junior/pull/6141)
- Remove redundant component tests by @thomasjiangcy with @sentry-junior in [#6135](https://github.com/getsentry/junior/pull/6135)

#### Other

- (dashboard) Remove redundant component and E2E tests by @thomasjiangcy with @sentry-junior in [#6142](https://github.com/getsentry/junior/pull/6142)
- (identities) Read a just-changed User without the load lock by @BYK with @sentry-junior in [#6150](https://github.com/getsentry/junior/pull/6150)
- (skills) Discover skills once per process outside development by @BYK with @sentry-junior in [#6149](https://github.com/getsentry/junior/pull/6149)
- (tools) Keep the closest-results note when the results are in context by @BYK with @sentry-junior in [#6145](https://github.com/getsentry/junior/pull/6145)

## 0.364.0

### New Features ✨

#### Acp

- Fit replies and questions to clients on another machine by @markatsentry with @sentry-junior and @claude in [#6107](https://github.com/getsentry/junior/pull/6107)
- List, resume and title sessions, and fix v1 fallback and replays by @markatsentry with @sentry-junior and @claude in [#6101](https://github.com/getsentry/junior/pull/6101)

#### Tools

- Show the search decision all parameter names by @BYK with @sentry-junior in [#6121](https://github.com/getsentry/junior/pull/6121)
- Do not repeat searchTools results that are in context by @BYK with @sentry-junior in [#6096](https://github.com/getsentry/junior/pull/6096)
- Run MCP tools with executeTool by @BYK with @sentry-junior in [#6094](https://github.com/getsentry/junior/pull/6094)
- Find a plugin's skills and MCP provider by its source by @BYK with @sentry-junior in [#6095](https://github.com/getsentry/junior/pull/6095)
- Find skills and MCP providers with searchTools by @BYK with @sentry-junior in [#6092](https://github.com/getsentry/junior/pull/6092)
- Pick searchTools results with the decision model by @BYK with @sentry-junior in [#6087](https://github.com/getsentry/junior/pull/6087)

#### Other

- (check) Fail when a skill is too long to load whole by @BYK with @sentry-junior in [#6091](https://github.com/getsentry/junior/pull/6091)
- (compaction) Compact idle Threads from a lower mark by @BYK with @sentry-junior in [#6068](https://github.com/getsentry/junior/pull/6068)
- (dashboard) Run a scheduled automation now from its page by @juraj-blahunka with @sentry-junior in [#6067](https://github.com/getsentry/junior/pull/6067)
- (ios) Filter the Inbox by type and pinned Threads by @armcknight with @sentry-junior in [#6037](https://github.com/getsentry/junior/pull/6037)
- (memory) Pick recalled memories and related work with the decision model by @BYK with @sentry-junior in [#6122](https://github.com/getsentry/junior/pull/6122)
- (skills) List only skills marked direct in every Turn by @BYK with @sentry-junior in [#6119](https://github.com/getsentry/junior/pull/6119)

### Bug Fixes 🐛

#### GitHub

- Say that github_updateIssue closes and reopens issues by @BYK with @sentry-junior in [#6123](https://github.com/getsentry/junior/pull/6123)
- Record steps that wait for a PR merge as To-dos by @BYK with @sentry-junior in [#5528](https://github.com/getsentry/junior/pull/5528)

#### Prompt

- Skip the skill search for a lookup that listed tools can answer by @BYK with @sentry-junior in [#6126](https://github.com/getsentry/junior/pull/6126)
- State the tool result cap without asking for less output by @BYK with @sentry-junior in [#6090](https://github.com/getsentry/junior/pull/6090)

#### Sandbox

- Keep Docker egress certificate serials valid DER by @thomasjiangcy with @sentry-junior in [#6128](https://github.com/getsentry/junior/pull/6128)
- Keep a sandbox persistent after its work is pushed by @BYK with @sentry-junior in [#6078](https://github.com/getsentry/junior/pull/6078)

#### Other

- (checks) Walk thread-events in the core import closure check by @thomasjiangcy with @sentry-junior in [#6127](https://github.com/getsentry/junior/pull/6127)
- (dashboard) Stop clipping the last letter of reasoning previews by @jamieQ with @sentry-junior in [#6071](https://github.com/getsentry/junior/pull/6071)
- (deps) Resolve open Dependabot alerts by @BYK with @sentry-junior in [#6074](https://github.com/getsentry/junior/pull/6074)
- (events) Keep non-terminal Quiet Events quiet on a child agent's Watch by @sentry-junior in [#5649](https://github.com/getsentry/junior/pull/5649)
- (ios) Dismiss the keyboard when the drawer opens by @armcknight with @sentry-junior in [#6034](https://github.com/getsentry/junior/pull/6034)
- (threads) Store Slack names on arrival instead of asking Slack on load by @thomasjiangcy with @sentry-junior in [#6045](https://github.com/getsentry/junior/pull/6045)
- (tools) Let the agent judge when no tool clearly fits a search by @BYK with @sentry-junior in [#6093](https://github.com/getsentry/junior/pull/6093)
- (turns) Record the error of a refused tool call on its span by @BYK with @sentry-junior in [#6083](https://github.com/getsentry/junior/pull/6083)

### Documentation 📚

#### Design

- Remove two closed gaps about search by @BYK with @sentry-junior in [#6125](https://github.com/getsentry/junior/pull/6125)
- Put skills, tools, and MCP providers behind one search by @BYK with @sentry-junior in [#6085](https://github.com/getsentry/junior/pull/6085)

### Internal Changes 🔧

#### API

- Remove redundant API and MCP tool tests by @thomasjiangcy with @sentry-junior in [#6134](https://github.com/getsentry/junior/pull/6134)
- Move schemas and helpers to the code that owns them by @thomasjiangcy with @sentry-junior in [#6042](https://github.com/getsentry/junior/pull/6042)
- Move the operation toolkit out of the web API by @thomasjiangcy with @sentry-junior in [#6041](https://github.com/getsentry/junior/pull/6041)

#### Deps

- Upgrade to Vitest 5 by @thomasjiangcy with @sentry-junior in [#6110](https://github.com/getsentry/junior/pull/6110)
- Move shared dependencies to the pnpm catalog by @BYK with @sentry-junior in [#6079](https://github.com/getsentry/junior/pull/6079)

#### Evals

- Remove redundant evals by @thomasjiangcy with @sentry-junior in [#6144](https://github.com/getsentry/junior/pull/6144)
- Give the classifier evals a Postgres database by @thomasjiangcy with @sentry-junior in [#6133](https://github.com/getsentry/junior/pull/6133)
- Let the creator credentials case search more than once by @thomasjiangcy with @sentry-junior in [#6103](https://github.com/getsentry/junior/pull/6103)
- Remove the temporary pool recall step by @BYK with @sentry-junior in [#6082](https://github.com/getsentry/junior/pull/6082)
- Match the pool recall cases to the usual mix of requests by @BYK with @sentry-junior in [#6080](https://github.com/getsentry/junior/pull/6080)
- Measure recall of one pool of skills, tools, and MCP providers by @BYK with @sentry-junior in [#5959](https://github.com/getsentry/junior/pull/5959)

#### Junior

- Remove redundant integration tests, files t by @thomasjiangcy with @sentry-junior in [#6143](https://github.com/getsentry/junior/pull/6143)
- Remove redundant integration tests, files a to r by @thomasjiangcy with @sentry-junior in [#6139](https://github.com/getsentry/junior/pull/6139)
- Remove redundant Slack, Sandbox and Automation tool tests by @thomasjiangcy with @sentry-junior in [#6136](https://github.com/getsentry/junior/pull/6136)

#### Tools

- Drop the MCP provider list from the searchTools description by @BYK with @sentry-junior in [#6112](https://github.com/getsentry/junior/pull/6112)
- Let each feature own its agent tools by @thomasjiangcy with @sentry-junior in [#6104](https://github.com/getsentry/junior/pull/6104)
- Lower the tool result cap to 16,000 characters by @BYK with @sentry-junior in [#6089](https://github.com/getsentry/junior/pull/6089)
- Build the agent tool list at app setup by @thomasjiangcy with @sentry-junior in [#6044](https://github.com/getsentry/junior/pull/6044)

#### Types

- Run typecheck with tsrs by @thomasjiangcy with @sentry-junior in [#6109](https://github.com/getsentry/junior/pull/6109)
- Keep a type-check cache for every package by @thomasjiangcy with @sentry-junior in [#6039](https://github.com/getsentry/junior/pull/6039)
- Check Junior's source and tests as two projects by @thomasjiangcy with @sentry-junior in [#6021](https://github.com/getsentry/junior/pull/6021)

#### Other

- (cards) Let Automations and Slack register their own object cards by @thomasjiangcy with @sentry-junior in [#6047](https://github.com/getsentry/junior/pull/6047)
- (dashboard) Split and trim the inbox E2E tests that run at the time limit by @thomasjiangcy with @sentry-junior in [#6132](https://github.com/getsentry/junior/pull/6132)
- (github) Make mocked installation tokens expire relative to now by @thomasjiangcy with @sentry-junior in [#6130](https://github.com/getsentry/junior/pull/6130)
- (ios) List what is new since the last build in TestFlight notes by @armcknight with @sentry-junior in [#6036](https://github.com/getsentry/junior/pull/6036)
- (lint) Run type-aware rules with tsrs by @thomasjiangcy with @sentry-junior in [#6106](https://github.com/getsentry/junior/pull/6106)
- (plugins) Remove redundant GitHub, Google, Sentry, and Vercel tests by @thomasjiangcy with @sentry-junior in [#6140](https://github.com/getsentry/junior/pull/6140)
- (sandbox) Stop idle sandboxes one keepalive after last activity by @BYK with @sentry-junior in [#5942](https://github.com/getsentry/junior/pull/5942)
- (skills) List sentry, notion, and linear in every Turn by @BYK with @sentry-junior in [#6124](https://github.com/getsentry/junior/pull/6124)
- (slack) Return the real private channel shape from the fixture by @thomasjiangcy with @sentry-junior in [#6129](https://github.com/getsentry/junior/pull/6129)
- (threads) Move the Thread and question formats out of the API layer by @thomasjiangcy with @sentry-junior in [#6046](https://github.com/getsentry/junior/pull/6046)
- (turns) Stop writing the Slack text key on Turn inputs by @thomasjiangcy with @sentry-junior in [#6038](https://github.com/getsentry/junior/pull/6038)
- Assert that run-now starts a run and declined sends -1 by @thomasjiangcy with @sentry-junior in [#6131](https://github.com/getsentry/junior/pull/6131)
- Give every folder one layer and stop features from importing each other by @thomasjiangcy with @sentry-junior in [#6100](https://github.com/getsentry/junior/pull/6100)
- Keep Dependabot PRs out of the stale PR timer by @BYK with @sentry-junior in [#6076](https://github.com/getsentry/junior/pull/6076)
- Move four small shared files below the code that uses them by @thomasjiangcy with @sentry-junior in [#6043](https://github.com/getsentry/junior/pull/6043)
- Enforce one import direction between layers by @thomasjiangcy with @sentry-junior in [#6040](https://github.com/getsentry/junior/pull/6040)

## 0.363.0

### New Features ✨

#### iOS

- Show the status text in the compact Live Activity by @armcknight with @sentry-junior in [#6022](https://github.com/getsentry/junior/pull/6022)
- Answer questions from the Inbox by @armcknight with @sentry-junior in [#6023](https://github.com/getsentry/junior/pull/6023)
- Show questions, answers, and agent messages in the transcript by @armcknight with @sentry-junior in [#5901](https://github.com/getsentry/junior/pull/5901)
- Add push notification settings by @armcknight with @sentry-junior in [#6025](https://github.com/getsentry/junior/pull/6025)
- Serve the iOS app's site association for dashboard links by @armcknight and @sebastianv1 with @sentry-junior in [#5940](https://github.com/getsentry/junior/pull/5940)
- Open universal links to the dashboard in the app by @armcknight and @sebastianv1 with @sentry-junior in [#5938](https://github.com/getsentry/junior/pull/5938)

#### Other

- (acp) Ask the client to connect an account while a prompt's Turn waits by @markatsentry with @sentry-junior in [#5954](https://github.com/getsentry/junior/pull/5954)
- (sandbox) Keep the files of a sandbox with work at risk across a stop by @BYK with @sentry-junior in [#5991](https://github.com/getsentry/junior/pull/5991)
- (slack) List thread files for Junior to open by @thomasjiangcy with @sentry-junior in [#6008](https://github.com/getsentry/junior/pull/6008)

### Bug Fixes 🐛

#### iOS

- Keep the Inbox badge equal to the To do section by @armcknight with @sentry-junior in [#6031](https://github.com/getsentry/junior/pull/6031)
- Tighten the Live Activity in the Dynamic Island by @armcknight with @sentry-junior in [#6010](https://github.com/getsentry/junior/pull/6010)

#### Other

- (db) Apply the SQL statement timeout as a role default by @BYK with @sentry-junior in [#5831](https://github.com/getsentry/junior/pull/5831)

### Internal Changes 🔧

#### Threads

- Pass the web actor on the inbound message by @thomasjiangcy with @sentry-junior in [#6015](https://github.com/getsentry/junior/pull/6015)
- Read queued and stopped messages from the inbox rows by @thomasjiangcy with @sentry-junior in [#6014](https://github.com/getsentry/junior/pull/6014)
- Delete the unused pending reaction cleanup by @thomasjiangcy with @sentry-junior in [#6012](https://github.com/getsentry/junior/pull/6012)

#### Types

- Declare the build-time modules with light types by @thomasjiangcy with @sentry-junior in [#6017](https://github.com/getsentry/junior/pull/6017)
- Check the dashboard and evals against Junior's declarations by @thomasjiangcy with @sentry-junior in [#6013](https://github.com/getsentry/junior/pull/6013)

#### Other

- (cache-warming) Drop the compat prefix and main's engine field by @thomasjiangcy with @sentry-junior in [#5878](https://github.com/getsentry/junior/pull/5878)
- (deps) Bump Sentry JavaScript SDK to 11.29.0 by @sentry-junior in [#5976](https://github.com/getsentry/junior/pull/5976)
- (guardian) Remove MCP hints and Turn helpers that nothing reads by @sentry-junior in [#6019](https://github.com/getsentry/junior/pull/6019)
- (notifications) Drop the junior_push_subscriptions table by @armcknight with @sentry-junior in [#5995](https://github.com/getsentry/junior/pull/5995)
- (plugins) Build core registrations once at the composition root by @thomasjiangcy with @sentry-junior in [#5908](https://github.com/getsentry/junior/pull/5908)
- (slack) Remove the default repo shortcut by @thomasjiangcy with @sentry-junior in [#6009](https://github.com/getsentry/junior/pull/6009)
- (turns) Find child result senders by Turn id by @thomasjiangcy with @sentry-junior in [#5880](https://github.com/getsentry/junior/pull/5880)
- Keep the app context types light by @thomasjiangcy with @sentry-junior in [#6020](https://github.com/getsentry/junior/pull/6020)
- Break the snapshot-build and thread-schema import cycles by @thomasjiangcy with @sentry-junior in [#6018](https://github.com/getsentry/junior/pull/6018)
- Split light helpers out of files that load the engine by @thomasjiangcy with @sentry-junior in [#6016](https://github.com/getsentry/junior/pull/6016)

## 0.362.0

### New Features ✨

#### iOS

- Say "Waiting on you" in a Live Activity until you answer by @armcknight with @sentry-junior in [#6001](https://github.com/getsentry/junior/pull/6001)
- Show the latest reasoning and a name in every Live Activity by @armcknight with @sentry-junior in [#5998](https://github.com/getsentry/junior/pull/5998)

#### Notifications

- Name each iOS device in the push device list by @armcknight with @sentry-junior in [#6004](https://github.com/getsentry/junior/pull/6004)
- Push Automation alerts to their creator by @armcknight with @sentry-junior in [#5993](https://github.com/getsentry/junior/pull/5993)

#### Other

- (tools) Let viewImage open a stored attachment by @thomasjiangcy with @sentry-junior in [#6007](https://github.com/getsentry/junior/pull/6007)

### Bug Fixes 🐛

#### iOS

- Hide the push of an Inbox item that was just read by @armcknight with @sentry-junior in [#6005](https://github.com/getsentry/junior/pull/6005)
- Send a notification answer again when its connection was lost by @armcknight with @sentry-junior in [#5997](https://github.com/getsentry/junior/pull/5997)
- Stop crashes at launch with a Live Activity and on notification taps by @armcknight with @sentry-junior in [#5996](https://github.com/getsentry/junior/pull/5996)

#### Notifications

- Put the question in the push body, not the title by @armcknight with @sentry-junior in [#5999](https://github.com/getsentry/junior/pull/5999)
- Show the pull request's title and Thread in review pushes by @armcknight with @sentry-junior in [#6000](https://github.com/getsentry/junior/pull/6000)

#### Other

- (slack) Keep earlier thread messages that have only files by @thomasjiangcy with @sentry-junior in [#6006](https://github.com/getsentry/junior/pull/6006)
- (threads) Keep other people's queued messages when a Turn is stopped by @thomasjiangcy with @sentry-junior in [#6003](https://github.com/getsentry/junior/pull/6003)

### Internal Changes 🔧

- (ios) Log make task output, and add mock-server, beta, and help tasks by @armcknight with @sentry-junior in [#5994](https://github.com/getsentry/junior/pull/5994)
- (threads) Type Message meta with a host-owned schema by @thomasjiangcy with @sentry-junior in [#5978](https://github.com/getsentry/junior/pull/5978)

## 0.361.0

### New Features ✨

#### iOS

- Answer Junior's questions from their notifications by @armcknight with @sentry-junior in [#5930](https://github.com/getsentry/junior/pull/5930)
- Send Junior the widgets' push token by @armcknight with @sentry-junior in [#5927](https://github.com/getsentry/junior/pull/5927)
- Add read-only Inbox and Automations widgets with a moody Junior by @armcknight with @sentry-junior in [#5841](https://github.com/getsentry/junior/pull/5841)
- Show a Thread's work in a Live Activity by @armcknight with @sentry-junior in [#5922](https://github.com/getsentry/junior/pull/5922)

#### Notifications

- Reload iPhone widgets with WidgetKit pushes by @armcknight with @sentry-junior in [#5935](https://github.com/getsentry/junior/pull/5935)
- Push Thread/Automation updates to iOS Live Activities by @armcknight with @sentry-junior in [#5837](https://github.com/getsentry/junior/pull/5837)
- Send Inbox pushes to iOS devices through APNs by @armcknight with @sentry-junior in [#5834](https://github.com/getsentry/junior/pull/5834)
- Store every push token kind and keep a warm APNs connection by @armcknight with @sentry-junior in [#5939](https://github.com/getsentry/junior/pull/5939)

## 0.360.1

### Bug Fixes 🐛

- (guardian) Ask only about dangerous actions, and deny only leaks by @dcramer with @claude in [#5987](https://github.com/getsentry/junior/pull/5987)
- (retention) Give the expired roots selection its own statement timeout by @BYK with @sentry-junior in [#5990](https://github.com/getsentry/junior/pull/5990)

## 0.360.0

### New Features ✨

- (ci) Fail CI when the always-on prompt leaves its token budget by @BYK with @sentry-junior in [#5956](https://github.com/getsentry/junior/pull/5956)
- (cli) Check skill findability in junior check by @BYK with @sentry-junior in [#5964](https://github.com/getsentry/junior/pull/5964)
- (mcp-gateway) Give other agents Junior's tools, accounts, and skills by @dcramer with @claude in [#5985](https://github.com/getsentry/junior/pull/5985)
- (models) Add Claude Opus 5.6 to the AI Gateway model overrides by @dcramer with @sentry-junior in [#5989](https://github.com/getsentry/junior/pull/5989)
- (sandbox) Record uncommitted and unpushed work at wake end by @BYK with @sentry-junior in [#5946](https://github.com/getsentry/junior/pull/5946)

### Bug Fixes 🐛

#### GitHub

- Recognize employees and start no work for outsiders by @dcramer with @claude in [#5984](https://github.com/getsentry/junior/pull/5984)
- Mark a Junior draft ready when its requester is already asked by @BYK with @sentry-junior in [#5973](https://github.com/getsentry/junior/pull/5973)

#### MCP

- Send each MCP provider its own sign-in link by @vbonnet with @claude in [#5945](https://github.com/getsentry/junior/pull/5945)
- Wait for a sign-in that a plugin tool's own MCP call needs by @vbonnet and @thomasjiangcy with @claude and @sentry-junior in [#5936](https://github.com/getsentry/junior/pull/5936)

#### Prompt

- Send per-Thread capability sections after the shared block by @BYK with @sentry-junior in [#5966](https://github.com/getsentry/junior/pull/5966)
- Fold the current capability sections into the system prompt by @BYK with @sentry-junior in [#5965](https://github.com/getsentry/junior/pull/5965)
- Share one cached system block across Thread kinds by @BYK with @sentry-junior in [#5963](https://github.com/getsentry/junior/pull/5963)

#### Turns

- Write the Turn end and notices outside compat, derive answered inputs by @thomasjiangcy with @sentry-junior in [#5913](https://github.com/getsentry/junior/pull/5913)
- Record turn_started when the Turn takes its inputs by @thomasjiangcy with @sentry-junior in [#5911](https://github.com/getsentry/junior/pull/5911)

#### Other

- (acp) Save a session's Thread on its first prompt by @markatsentry with @sentry-junior in [#5950](https://github.com/getsentry/junior/pull/5950)
- (agents) Name the live Watch in a still-working child's update by @BYK with @sentry-junior in [#5958](https://github.com/getsentry/junior/pull/5958)
- (cache-warming) Price a warmup at one cache read by @BYK with @sentry-junior in [#5972](https://github.com/getsentry/junior/pull/5972)
- (delivery) Bind a sent reply's Slack thread in the outbox's commit by @thomasjiangcy with @sentry-junior in [#5962](https://github.com/getsentry/junior/pull/5962)
- (evals) Write history fixture rows like a real Turn by @BYK with @sentry-junior in [#5975](https://github.com/getsentry/junior/pull/5975)
- (sign-in) Send MCP sign-in through the auth gate, one web card per provider by @thomasjiangcy with @sentry-junior in [#5953](https://github.com/getsentry/junior/pull/5953)
- (threads) Keep main-era Turns out of the derived thread context cursor by @thomasjiangcy with @sentry-junior in [#5979](https://github.com/getsentry/junior/pull/5979)
- (tools) Steer bash toward batched scripts and foreground runs by @BYK with @sentry-junior in [#5957](https://github.com/getsentry/junior/pull/5957)

### Documentation 📚

- (telemetry) Sum model spend over gen_ai.chat spans by @BYK with @sentry-junior in [#5981](https://github.com/getsentry/junior/pull/5981)

### Internal Changes 🔧

#### Turns

- Thin turn_started, store core failure codes, bump detail in commitStep by @thomasjiangcy with @sentry-junior in [#5968](https://github.com/getsentry/junior/pull/5968)
- Core writes input Messages and their projection in the take by @thomasjiangcy with @sentry-junior in [#5960](https://github.com/getsentry/junior/pull/5960)
- Drop the compat prefix from held inputs, Slack backfill and failed-input context by @thomasjiangcy with @sentry-junior in [#5881](https://github.com/getsentry/junior/pull/5881)

#### Other

- (acp) Back off idle SSE polls and skip unchanged stream reads by @markatsentry with @sentry-junior in [#5949](https://github.com/getsentry/junior/pull/5949)
- (dashboard) Center the HTML page frame after it fits its page by @BYK with @sentry-junior in [#5967](https://github.com/getsentry/junior/pull/5967)
- (db) Drop junior_threads.execution_status and execution_updated_at by @thomasjiangcy with @sentry-junior in [#5928](https://github.com/getsentry/junior/pull/5928)
- (delivery) Give reply Messages a delivery owner and store their source seq by @thomasjiangcy with @sentry-junior in [#5969](https://github.com/getsentry/junior/pull/5969)
- (mcp-gateway) Cut most of the gateway's ties to Junior's harness by @dcramer with @claude in [#5986](https://github.com/getsentry/junior/pull/5986)
- (memory) Vacuum the memory tables after 1,000 changed rows by @BYK with @sentry-junior in [#5980](https://github.com/getsentry/junior/pull/5980)
- (threads) Strip unknown fields when reading stored Messages by @thomasjiangcy with @sentry-junior in [#5974](https://github.com/getsentry/junior/pull/5974)

## 0.359.0

### New Features ✨

- (acp) Sign in on desktop without a code and rotate refresh credentials by @markatsentry with @sentry-junior in [#5948](https://github.com/getsentry/junior/pull/5948)

### Internal Changes 🔧

- (ios) Update Ruby gems by @armcknight with @sentry-junior in [#5944](https://github.com/getsentry/junior/pull/5944)

## 0.358.0

### New Features ✨

#### MCP

- Serve thread.updated and inbox_item.added as MCP Events by @markatsentry with @sentry-junior in [#5932](https://github.com/getsentry/junior/pull/5932)
- Serve protocol 2026-07-28 from MCP SDK v2 by @markatsentry with @sentry-junior in [#5789](https://github.com/getsentry/junior/pull/5789)

#### Other

- (html-pages) Show HTML pages inline in the conversation by @joshcirre with @sentry-junior in [#5920](https://github.com/getsentry/junior/pull/5920)
- (oauth) Finish personal sign-in links in the browser that opened them by @dcramer with @claude in [#5934](https://github.com/getsentry/junior/pull/5934)

### Bug Fixes 🐛

- (threads) Settle Threads left waiting on a main sign-in by @vbonnet with @claude in [#5937](https://github.com/getsentry/junior/pull/5937)

## 0.357.0

### New Features ✨

- (dashboard) Split the layout across the fold of a foldable in book pose by @BYK with @sentry-junior in [#5917](https://github.com/getsentry/junior/pull/5917)
- (mcp) Let a plugin trust its server's read-only tool marks by @dcramer with @sentry-junior in [#5925](https://github.com/getsentry/junior/pull/5925)
- (slack) Move work to Slack code channels by @markatsentry with @sentry-junior in [#5829](https://github.com/getsentry/junior/pull/5829)
- (telemetry) Record core model requests with piAiIntegration by @mydea with @sentry-junior in [#5870](https://github.com/getsentry/junior/pull/5870)

### Bug Fixes 🐛

#### Guardian

- Ask before the organization's financial figures go public by @dcramer with @sentry-junior in [#5923](https://github.com/getsentry/junior/pull/5923)
- Restore the unrequested examples that the trim removed by @dcramer with @sentry-junior in [#5924](https://github.com/getsentry/junior/pull/5924)
- Stop asking about hand-offs, Sandbox files, and form instructions by @dcramer with @sentry-junior in [#5916](https://github.com/getsentry/junior/pull/5916)

#### Other

- (github) Keep internal financial info out of public GitHub text by @juraj-blahunka with @sentry-junior in [#5921](https://github.com/getsentry/junior/pull/5921)
- (linear) Support Linear's new MCP tool set by @mtopo27 with @claude in [#5918](https://github.com/getsentry/junior/pull/5918)
- (mcp) Fail unlisted service-account tools for system actors by @mtopo27 with @claude in [#5919](https://github.com/getsentry/junior/pull/5919)
- (telemetry) Serialize gen_ai attributes without size limits by @mydea with @sentry-junior in [#5910](https://github.com/getsentry/junior/pull/5910)

### Documentation 📚

- (acp) Explain setup by client capability and transport by @markatsentry with @sentry-junior in [#5915](https://github.com/getsentry/junior/pull/5915)

### Internal Changes 🔧

#### Threads

- Stop naming the execution status columns by @thomasjiangcy with @sentry-junior in [#5909](https://github.com/getsentry/junior/pull/5909)
- Delete ThreadStore.recordExecution by @thomasjiangcy with @sentry-junior in [#5906](https://github.com/getsentry/junior/pull/5906)

#### Other

- (lint) Guard the runtime import graph with oxlint and ast-grep rules by @thomasjiangcy with @sentry-junior in [#5907](https://github.com/getsentry/junior/pull/5907)

## 0.356.0

### New Features ✨

- (dashboard) Open published artifacts in the side panel and collapse the Artifacts list by @thomasjiangcy with @sentry-junior in [#5899](https://github.com/getsentry/junior/pull/5899)

### Bug Fixes 🐛

- (mcp) Ask for an MCP sign-in only when the model uses the provider by @thomasjiangcy with @sentry-junior in [#5900](https://github.com/getsentry/junior/pull/5900)

### Internal Changes 🔧

#### Threads

- Derive turnActive from open Turns and stop writing the execution columns by @thomasjiangcy with @sentry-junior in [#5903](https://github.com/getsentry/junior/pull/5903)
- Write Thread status at Turn lifecycle events by @thomasjiangcy with @sentry-junior in [#5902](https://github.com/getsentry/junior/pull/5902)

#### Other

- (lint) Run type-aware Oxlint rules in pnpm lint, not before each commit by @thomasjiangcy with @sentry-junior in [#5897](https://github.com/getsentry/junior/pull/5897)
- (typecheck) Keep declaration signatures in the type check cache by @thomasjiangcy with @sentry-junior in [#5896](https://github.com/getsentry/junior/pull/5896)

## 0.355.0

### New Features ✨

- (acp) Set up a deployment URL during terminal sign-in by @markatsentry with @sentry-junior in [#5890](https://github.com/getsentry/junior/pull/5890)

### Bug Fixes 🐛

- (acp) Offer terminal setup only when the client opts in by @markatsentry with @sentry-junior in [#5894](https://github.com/getsentry/junior/pull/5894)

### Internal Changes 🔧

- (ios) Take iPhone Duo screenshots closed, open like a book, and fully open by @armcknight with @sentry-junior in [#5447](https://github.com/getsentry/junior/pull/5447)
- (telemetry) Stop emitting main's requeue events and the Turn engine tag by @thomasjiangcy with @sentry-junior in [#5891](https://github.com/getsentry/junior/pull/5891)

## 0.354.3

### Bug Fixes 🐛

- (acp) Accept T3 session setup and keep client MCP credentials local by @markatsentry with @sentry-junior and @claude in [#5888](https://github.com/getsentry/junior/pull/5888)

## 0.354.2

### Bug Fixes 🐛

#### Acp

- Ignore extra top-level fields in JSON-RPC messages by @markatsentry with @sentry-junior and @claude in [#5887](https://github.com/getsentry/junior/pull/5887)
- Log the sign-in code when a client shows the sign-in by @markatsentry with @sentry-junior and @claude in [#5877](https://github.com/getsentry/junior/pull/5877)

#### Other

- (github) Credit the Work owner as commit co-author in Event and child agent Turns by @BYK with @sentry-junior in [#5885](https://github.com/getsentry/junior/pull/5885)

## 0.354.1

### Bug Fixes 🐛

- (agents) Keep children waiting on Watches out of done by @joshcirre and @thomasjiangcy with @sentry-junior in [#5812](https://github.com/getsentry/junior/pull/5812)
- (retention) Select expired roots in one pass and vacuum purged events sooner by @BYK with @sentry-junior in [#5839](https://github.com/getsentry/junior/pull/5839)
- (turns) Post a quiet Turn's note with the cards of objects it created by @BYK with @sentry-junior in [#5872](https://github.com/getsentry/junior/pull/5872)

### Internal Changes 🔧

- (core) Move task-execution modules to core and delete createToolPipeline by @thomasjiangcy with @sentry-junior in [#5874](https://github.com/getsentry/junior/pull/5874)
- (db) Reject backfills on junior_thread_events in migrations by @thomasjiangcy with @sentry-junior in [#5869](https://github.com/getsentry/junior/pull/5869)
- (memory) Skip the reembed check for an hour after it finds nothing missing by @BYK with @sentry-junior in [#5875](https://github.com/getsentry/junior/pull/5875)
- (turns) Drop the raw operation-key lookup by @thomasjiangcy with @sentry-junior in [#5871](https://github.com/getsentry/junior/pull/5871)
- Fold the parity tests into plain integration tests by @thomasjiangcy with @sentry-junior in [#5873](https://github.com/getsentry/junior/pull/5873)

## 0.354.0

### Breaking Changes 🛠

- (core) Remove main's Turn engine. Every input now runs on the core Turn engine.
  - `createApp({ threadWork })` and `createApp({ threadWorkQueue })` are removed.
  - `createApp({ turnEngine })` accepts only `"core"` and has no effect. A later release removes it.
  - `JUNIOR_TURN_ENGINE` and the `turn.engine` Space and channel configuration are removed. A migration deletes stored `turn.engine` values.
  - `@sentry/junior/api` no longer exports `ThreadWorkQueue`, and `createJuniorApi` no longer takes `threadWorkQueue`.

## 0.353.0

### New Features ✨

- (sandbox) Refuse bash commands that wait for outside state by @BYK with @sentry-junior in [#5822](https://github.com/getsentry/junior/pull/5822)
- (slack) Name people in slackThreadRead results by @BYK with @sentry-junior in [#5842](https://github.com/getsentry/junior/pull/5842)

### Bug Fixes 🐛

- (child-agents) Name mentioned people in results sent to the parent by @BYK with @sentry-junior in [#5820](https://github.com/getsentry/junior/pull/5820)
- (github) Cut the sequential GitHub reads in the next action sync by @BYK with @sentry-junior in [#5828](https://github.com/getsentry/junior/pull/5828)
- (retention) Run the retention purge every hour by @BYK with @sentry-junior in [#5845](https://github.com/getsentry/junior/pull/5845)
- (sandbox) Install make in the sandbox base snapshot by @joshuarli with @sentry-junior in [#5716](https://github.com/getsentry/junior/pull/5716)
- (threads) Read Conversation keys in thread event pages by @BYK with @sentry-junior in [#5846](https://github.com/getsentry/junior/pull/5846)

### Internal Changes 🔧

- (db) Turn off GIN fastupdate on the event lexemes index by @BYK with @sentry-junior in [#5840](https://github.com/getsentry/junior/pull/5840)
- (threads) Rename the Thread store and work queue from Conversation names by @dcramer with @sentry-junior in [#5835](https://github.com/getsentry/junior/pull/5835)

## 0.352.0

### New Features ✨

#### Dashboard

- Show working child agents above the composer by @joshcirre with @sentry-junior in [#5701](https://github.com/getsentry/junior/pull/5701)
- Show a started Thread once on its parent's transcript by @BYK with @sentry-junior in [#5744](https://github.com/getsentry/junior/pull/5744)

#### Other

- (sandbox) Install unzip in the sandbox snapshot by @BYK with @sentry-junior in [#5833](https://github.com/getsentry/junior/pull/5833)
- (slack) Read public Slack threads from web Threads by @BYK with @sentry-junior in [#5830](https://github.com/getsentry/junior/pull/5830)
- (timers) Back off timer chains that wake with no reply by @BYK with @sentry-junior in [#5650](https://github.com/getsentry/junior/pull/5650)

### Bug Fixes 🐛

#### GitHub

- Stop the github-code skill from teaching gh run watch by @BYK with @sentry-junior in [#5821](https://github.com/getsentry/junior/pull/5821)
- Check only wanted pull requests in the merge conflict heartbeat, and repositories at the same time by @BYK with @sentry-junior in [#5827](https://github.com/getsentry/junior/pull/5827)

#### Other

- (attribution) Credit the Event author in child agents and MCP calls by @sentry-junior in [#5745](https://github.com/getsentry/junior/pull/5745)
- (automations) Say whether the requester can turn on creator credentials by @dcramer and @BYK with @sentry-junior in [#5832](https://github.com/getsentry/junior/pull/5832)
- (dashboard) Keep the area pane header in a narrow pane by @joshcirre with @sentry-junior in [#5703](https://github.com/getsentry/junior/pull/5703)
- (guardian) Classify a review deadline in retry backoff as a timeout by @BYK with @sentry-junior in [#5817](https://github.com/getsentry/junior/pull/5817)

### Internal Changes 🔧

#### API

- Remove needsViewer from MCP Inbox items by @armcknight with @sentry-junior in [#5786](https://github.com/getsentry/junior/pull/5786)
- Remove Event counts from MCP messages by @armcknight with @sentry-junior in [#5785](https://github.com/getsentry/junior/pull/5785)
- Remove cards and linked work from MCP getThread by @armcknight with @sentry-junior in [#5784](https://github.com/getsentry/junior/pull/5784)
- Remove Turn reasoning from MCP getThread by @armcknight with @sentry-junior in [#5783](https://github.com/getsentry/junior/pull/5783)

#### Other

- (ios) Tag ids, cursors, and tokens with swift-tagged by @armcknight with @sentry-junior in [#5790](https://github.com/getsentry/junior/pull/5790)
- (memory) Check for missing vectors from a live-memory index within the heartbeat budget by @BYK with @sentry-junior in [#5826](https://github.com/getsentry/junior/pull/5826)
- (threads) Rename conversationId keys to threadId by @dcramer with @sentry-junior in [#5816](https://github.com/getsentry/junior/pull/5816)
- Bump oxlint to 1.98.0 by @BYK with @sentry-junior in [#5815](https://github.com/getsentry/junior/pull/5815)

## 0.351.0

### New Features ✨

- (nitro) Pass Sentry upload options through juniorNitro() by @sentry-junior in [#5742](https://github.com/getsentry/junior/pull/5742)

### Bug Fixes 🐛

- (linear) Give a comment on an issue UUID the issue's team audience by @chargome with @sentry-junior in [#5583](https://github.com/getsentry/junior/pull/5583)

### Documentation 📚

- (ios) Say the app uses only the REST API by @armcknight with @sentry-junior in [#5801](https://github.com/getsentry/junior/pull/5801)

### Internal Changes 🔧

#### iOS

- Name REST routes after server operations by @armcknight with @sentry-junior in [#5800](https://github.com/getsentry/junior/pull/5800)
- Use only the REST API by @armcknight with @sentry-junior in [#5799](https://github.com/getsentry/junior/pull/5799)
- Serve the REST API from the mock server by @armcknight with @sentry-junior in [#5797](https://github.com/getsentry/junior/pull/5797)
- Answer the demo over the REST API by @armcknight with @sentry-junior in [#5796](https://github.com/getsentry/junior/pull/5796)

#### Other

- (dashboard) Refresh a Thread's memories only when they can change by @MathurAditya724 with @sentry-junior in [#5805](https://github.com/getsentry/junior/pull/5805)
- (dev) Skip declaration emit in the core watch build by @thomasjiangcy with @sentry-junior in [#5809](https://github.com/getsentry/junior/pull/5809)
- (nitro) Load plugin sets without the Junior runtime by @thomasjiangcy with @sentry-junior in [#5813](https://github.com/getsentry/junior/pull/5813)
- (telemetry) Share secret patterns between the logger and the payload filter by @mydea with @sentry-junior in [#5802](https://github.com/getsentry/junior/pull/5802)
- (threads) Speed up a big Thread's outline and child agent list by @MathurAditya724 with @sentry-junior in [#5810](https://github.com/getsentry/junior/pull/5810)

## 0.350.1

### Bug Fixes 🐛

- (ios) Show the countdown slider only when send after a pause is on by @armcknight with @sentry-junior in [#5793](https://github.com/getsentry/junior/pull/5793)
- (oauth) Name the iOS app on its consent page by @armcknight with @sentry-junior in [#5795](https://github.com/getsentry/junior/pull/5795)

### Internal Changes 🔧

#### API

- Remove profile photos from MCP by @armcknight with @sentry-junior in [#5782](https://github.com/getsentry/junior/pull/5782)
- Give MCP thread results their own schemas by @armcknight with @sentry-junior in [#5788](https://github.com/getsentry/junior/pull/5788)
- Remove MCP file uploads by @armcknight with @sentry-junior in [#5780](https://github.com/getsentry/junior/pull/5780)
- Stop sending x-junior-version on MCP responses by @armcknight with @sentry-junior in [#5779](https://github.com/getsentry/junior/pull/5779)

#### DB

- Drop the old-name Conversation views by @sentry-junior in [#5792](https://github.com/getsentry/junior/pull/5792)
- Rename Thread table keys from conversationId to threadId by @sentry-junior in [#5787](https://github.com/getsentry/junior/pull/5787)

## 0.350.0

### New Features ✨

- (reactions) Store agent reactions on the person's Message by @dcramer with @sentry-junior in [#5748](https://github.com/getsentry/junior/pull/5748)

### Internal Changes 🔧

- (db) Rename Conversation tables and columns to Thread by @dcramer with @sentry-junior in [#5732](https://github.com/getsentry/junior/pull/5732)

## 0.349.0

### New Features ✨

#### API

- Publish REST API resource metadata, so the iOS app signs in for REST by @armcknight with @sentry-junior in [#5755](https://github.com/getsentry/junior/pull/5755)
- Name REST photo paths in REST Thread views by @armcknight with @sentry-junior in [#5775](https://github.com/getsentry/junior/pull/5775)
- Read Inbox items and the Inbox badge from the REST API by @armcknight with @sentry-junior in [#5771](https://github.com/getsentry/junior/pull/5771)
- Return follow-up fields from the REST send route, and take its delivery by @armcknight with @sentry-junior in [#5769](https://github.com/getsentry/junior/pull/5769)
- Return follow-up fields from the REST createThread route by @armcknight with @sentry-junior in [#5768](https://github.com/getsentry/junior/pull/5768)
- Serve listThreadMessages as a REST route for the iOS app by @armcknight with @sentry-junior in [#5761](https://github.com/getsentry/junior/pull/5761)
- Serve getThread as a REST route for the iOS app by @armcknight with @sentry-junior in [#5760](https://github.com/getsentry/junior/pull/5760)

#### iOS

- Read one Automation and its runs from the REST API by @armcknight with @sentry-junior in [#5774](https://github.com/getsentry/junior/pull/5774)
- Search Automations with the REST API by @armcknight with @sentry-junior in [#5773](https://github.com/getsentry/junior/pull/5773)
- Read one Inbox item from the REST API by @armcknight with @sentry-junior in [#5772](https://github.com/getsentry/junior/pull/5772)
- Upload attachments with the REST API by @armcknight with @sentry-junior in [#5770](https://github.com/getsentry/junior/pull/5770)
- Rename Conversations with the REST API by @armcknight with @sentry-junior in [#5767](https://github.com/getsentry/junior/pull/5767)
- Pin Conversations with the REST API by @armcknight with @sentry-junior in [#5766](https://github.com/getsentry/junior/pull/5766)
- Archive Conversations with the REST API by @armcknight with @sentry-junior in [#5765](https://github.com/getsentry/junior/pull/5765)
- Cancel queued messages with the REST API by @armcknight with @sentry-junior in [#5764](https://github.com/getsentry/junior/pull/5764)
- Stop Turns with the REST API by @armcknight with @sentry-junior in [#5763](https://github.com/getsentry/junior/pull/5763)
- Mark Conversations read with the REST API by @armcknight with @sentry-junior in [#5762](https://github.com/getsentry/junior/pull/5762)
- List Conversations from the REST API by @armcknight with @sentry-junior in [#5759](https://github.com/getsentry/junior/pull/5759)
- Read the signed-in person from the REST API by @armcknight with @sentry-junior in [#5758](https://github.com/getsentry/junior/pull/5758)
- Read the server version from the REST API by @armcknight with @sentry-junior in [#5756](https://github.com/getsentry/junior/pull/5756)

### Bug Fixes 🐛

#### Evals

- Remove the conflicting instruction in the OAuth newest-request case by @dcramer with @sentry-junior in [#5750](https://github.com/getsentry/junior/pull/5750)
- Ignore thinking when history eval compares loaded rows by @dcramer with @sentry-junior in [#5746](https://github.com/getsentry/junior/pull/5746)

#### Other

- (attribution) Credit the person whose Event started a system Turn by @BYK with @sentry-junior in [#5743](https://github.com/getsentry/junior/pull/5743)
- (github) React to PR feedback only when the PR itself is watched by @dcramer with @sentry-junior in [#5751](https://github.com/getsentry/junior/pull/5751)
- (ios) Debounce the Automations search by @armcknight with @sentry-junior in [#5778](https://github.com/getsentry/junior/pull/5778)

### Internal Changes 🔧

#### iOS

- Name the app's tools with an enum by @sentry-junior in [#5777](https://github.com/getsentry/junior/pull/5777)
- Rename Conversation to Thread in the iOS app by @armcknight with @sentry-junior in [#5776](https://github.com/getsentry/junior/pull/5776)

#### Other

- (api) Give the REST API its own OAuth server, apart from MCP's by @armcknight with @sentry-junior in [#5754](https://github.com/getsentry/junior/pull/5754)
- (parity) Drop the deleted move tool from the Space move row's sources by @sentry-junior in [#5747](https://github.com/getsentry/junior/pull/5747)
- (tools) Serve join, leave, listSpaces, and user customization tools from operations by @dcramer with @sentry-junior in [#5738](https://github.com/getsentry/junior/pull/5738)

## 0.348.0

### Breaking Changes 🛠

- (sentry) Set up Sentry with @sentry/node/nitro instead of @sentry/nitro by @mydea with @sentry-junior in [#5695](https://github.com/getsentry/junior/pull/5695)

### New Features ✨

- (dashboard) Swap to a newer draft build in place, at the same scroll by @thomasjiangcy with @sentry-junior in [#5737](https://github.com/getsentry/junior/pull/5737)
- (sandbox) Run bash commands at the same time by @thomasjiangcy with @sentry-junior in [#5609](https://github.com/getsentry/junior/pull/5609)
- (threads) Expose Thread and Space operations to the agent by @dcramer with @sentry-junior in [#5729](https://github.com/getsentry/junior/pull/5729)

### Bug Fixes 🐛

#### Sandbox

- Open a streamed file only after the sandbox is ready by @BYK with @sentry-junior in [#5740](https://github.com/getsentry/junior/pull/5740)
- Cap agent commands in their own cgroup on Vercel by @thomasjiangcy with @sentry-junior in [#5739](https://github.com/getsentry/junior/pull/5739)

#### Other

- (agent) Keep the AGENTS.md copy when the Sandbox cannot answer by @BYK with @sentry-junior in [#5741](https://github.com/getsentry/junior/pull/5741)

### Internal Changes 🔧

- Remove code comments by @joshcirre and @dcramer with @sentry-junior in [#5709](https://github.com/getsentry/junior/pull/5709)

## 0.347.0

### New Features ✨

#### Guardian

- Give Guardian the audience of each plugin's hosts for commands by @dcramer with @sentry-junior in [#5708](https://github.com/getsentry/junior/pull/5708)
- Tell Guardian that a command's output is not a send by @dcramer with @sentry-junior in [#5723](https://github.com/getsentry/junior/pull/5723)

#### Other

- (artifacts) Build each edit of a previewed artifact as a draft build by @thomasjiangcy with @sentry-junior in [#5730](https://github.com/getsentry/junior/pull/5730)
- (dashboard) Show the draft build in the artifact panel's edit mode by @sentry-junior in [#5731](https://github.com/getsentry/junior/pull/5731)

### Bug Fixes 🐛

- (github) Cache repository access for repos outside the App installation by @markatsentry with @sentry-junior in [#5717](https://github.com/getsentry/junior/pull/5717)

### Documentation 📚

- Rename policies/conversation-access.md to thread-access.md by @dcramer with @sentry-junior in [#5728](https://github.com/getsentry/junior/pull/5728)
- Say Thread instead of Conversation in policies and repo skills by @sentry-junior in [#5727](https://github.com/getsentry/junior/pull/5727)

### Internal Changes 🔧

- (chat) Say Thread instead of Conversation in prompts and messages by @sentry-junior in [#5724](https://github.com/getsentry/junior/pull/5724)
- Say Thread instead of Conversation in code comments by @sentry-junior in [#5725](https://github.com/getsentry/junior/pull/5725)

## 0.346.0

### New Features ✨

#### Guardian

- Count a push to any branch but the default as a conventional step by @dcramer with @sentry-junior in [#5721](https://github.com/getsentry/junior/pull/5721)
- Record the effect that the review model judged by @dcramer with @sentry-junior in [#5706](https://github.com/getsentry/junior/pull/5706)

#### Other

- (agent-teams) Attach a started Thread's card to the next reply by @BYK with @sentry-junior in [#5534](https://github.com/getsentry/junior/pull/5534)
- (dashboard) Add a button that copies a table as Markdown by @lcian with @sentry-junior in [#5697](https://github.com/getsentry/junior/pull/5697)
- (events) Skip check events that another watched event covers by @BYK with @sentry-junior in [#5648](https://github.com/getsentry/junior/pull/5648)

### Bug Fixes 🐛

- (dashboard) Show the way back as a breadcrumb in area panes by @joshcirre with @sentry-junior in [#5700](https://github.com/getsentry/junior/pull/5700)
- (google) Stream any Drive file into the Sandbox by @BYK with @sentry-junior in [#5634](https://github.com/getsentry/junior/pull/5634)
- (inbox) Show only the title line on Slack item cards, and let anyone in the Conversation act by @sentry-junior in [#5055](https://github.com/getsentry/junior/pull/5055)
- (sandbox) Move a streamed file in the workspace directory by @sentry-junior in [#5710](https://github.com/getsentry/junior/pull/5710)
- (threads) Title a Thread from its pasted text file by @joshcirre with @sentry-junior in [#5707](https://github.com/getsentry/junior/pull/5707)
- (turns) Store core Turn operation results by a hash of the operation key by @thomasjiangcy with @sentry-junior in [#5722](https://github.com/getsentry/junior/pull/5722)

### Internal Changes 🔧

#### Chat

- Rename Conversation to Thread in model-facing names by @dcramer with @sentry-junior in [#5719](https://github.com/getsentry/junior/pull/5719)
- Rename Conversation names in chat by @sentry-junior in [#5711](https://github.com/getsentry/junior/pull/5711)

#### Other

- (core) Rename Conversation names in the rest of src by @sentry-junior in [#5712](https://github.com/getsentry/junior/pull/5712)
- (inbox) Read linked Conversation titles in one request by @BYK with @sentry-junior in [#5699](https://github.com/getsentry/junior/pull/5699)
- (test) Rename Conversation names in junior tests by @sentry-junior in [#5715](https://github.com/getsentry/junior/pull/5715)
- (threads) Rename Conversation names in the Thread store and API by @dcramer with @sentry-junior in [#5702](https://github.com/getsentry/junior/pull/5702)

## 0.345.0

### New Features ✨

#### Artifacts

- Publish the draft from the dev preview by @thomasjiangcy with @sentry-junior in [#5696](https://github.com/getsentry/junior/pull/5696)
- Save each Turn's artifact changes as a draft on origin by @thomasjiangcy with @sentry-junior in [#5693](https://github.com/getsentry/junior/pull/5693)

#### Dashboard

- Offer a new version in a toast, not a floating banner by @MathurAditya724 with @sentry-junior in [#5688](https://github.com/getsentry/junior/pull/5688)
- Tag installed-app spans and count failed page loads by @MathurAditya724 with @sentry-junior in [#5684](https://github.com/getsentry/junior/pull/5684)

#### Other

- (logging) Log Guardian decisions and OAuth account changes by @markatsentry with @sentry-junior in [#5690](https://github.com/getsentry/junior/pull/5690)
- (sandbox) Start Vercel sandboxes from a container image by @BYK with @sentry-junior in [#5678](https://github.com/getsentry/junior/pull/5678)

### Bug Fixes 🐛

#### Dashboard

- Report aborted browser requests as cancelled by @MathurAditya724 with @sentry-junior in [#5683](https://github.com/getsentry/junior/pull/5683)
- Prefetch a Conversation when a finger lands on its row by @MathurAditya724 with @sentry-junior in [#5682](https://github.com/getsentry/junior/pull/5682)
- Detect a new client build within one Junior version by @MathurAditya724 with @sentry-junior in [#5681](https://github.com/getsentry/junior/pull/5681)

#### Other

- (core) Hide inputs left on an ended Turn from the pending queue by @thomasjiangcy with @sentry-junior in [#5692](https://github.com/getsentry/junior/pull/5692)
- (logging) Drop per-plugin load logs and batch MCP annotation warnings by @markatsentry with @sentry-junior in [#5686](https://github.com/getsentry/junior/pull/5686)
- (oauth) Link back to Junior after a dashboard sign-in by @MathurAditya724 with @sentry-junior in [#5687](https://github.com/getsentry/junior/pull/5687)
- (sandbox) Leave Vercel's interactive shell port out of previews by @thomasjiangcy with @sentry-junior in [#5689](https://github.com/getsentry/junior/pull/5689)

## 0.344.0

### New Features ✨

- (hex) Read existing Hex threads and trim the hex skill by @dcramer with @sentry-junior in [#5680](https://github.com/getsentry/junior/pull/5680)

### Bug Fixes 🐛

#### Artifacts

- Load a new publish in the open panel by @thomasjiangcy with @sentry-junior in [#5685](https://github.com/getsentry/junior/pull/5685)
- Run tool git steps with the Actor's command env by @thomasjiangcy with @sentry-junior in [#5676](https://github.com/getsentry/junior/pull/5676)
- Show the live version from the published host by @thomasjiangcy with @sentry-junior in [#5677](https://github.com/getsentry/junior/pull/5677)

### Internal Changes 🔧

- (agent-browser) Embed visual QA screenshots by sandbox path by @sentry-junior in [#5679](https://github.com/getsentry/junior/pull/5679)

## 0.343.0

### New Features ✨

#### Artifacts

- Run the checkout steps in the artifact tools by @thomasjiangcy with @sentry-junior in [#5662](https://github.com/getsentry/junior/pull/5662)
- Let the CDN cache a published artifact's hashed files by @thomasjiangcy with @sentry-junior in [#5661](https://github.com/getsentry/junior/pull/5661)

#### Tools

- List expected arguments when a dispatched tool call misses its schema by @thomasjiangcy with @sentry-junior in [#5671](https://github.com/getsentry/junior/pull/5671)
- Return an exact tool name match first in searchTools by @thomasjiangcy with @sentry-junior in [#5667](https://github.com/getsentry/junior/pull/5667)

#### Other

- (github) Make clone and get-PR tools direct by @thomasjiangcy with @sentry-junior in [#5672](https://github.com/getsentry/junior/pull/5672)
- (skills) Return listed catalog tool schemas from loadSkill by @thomasjiangcy with @sentry-junior in [#5669](https://github.com/getsentry/junior/pull/5669)

### Documentation 📚

- (design) Record that invoked skills return no tool schemas by @thomasjiangcy with @sentry-junior in [#5675](https://github.com/getsentry/junior/pull/5675)

### Internal Changes 🔧

#### Parity

- Reach the Turn time limit only while the cut-off call runs by @thomasjiangcy with @sentry-junior in [#5673](https://github.com/getsentry/junior/pull/5673)
- Release the tree-stop children only after Slack's stop is stored by @thomasjiangcy with @sentry-junior in [#5665](https://github.com/getsentry/junior/pull/5665)

#### Other

- (attachments) Sign S3 presigned URLs at the real time by @thomasjiangcy with @sentry-junior in [#5666](https://github.com/getsentry/junior/pull/5666)
- (core) Keep a Turn's sandbox open across its steps in a wake by @thomasjiangcy with @sentry-junior in [#5674](https://github.com/getsentry/junior/pull/5674)
- (plugins) Give every empty-database migration test the same time limit by @thomasjiangcy with @sentry-junior in [#5668](https://github.com/getsentry/junior/pull/5668)
- Refresh shard durations and e2e weights from the first balanced run by @sentry-junior in [#5670](https://github.com/getsentry/junior/pull/5670)
- Balance integration and dashboard e2e shards by duration by @thomasjiangcy with @sentry-junior in [#5664](https://github.com/getsentry/junior/pull/5664)
- Check Postgres and Redis service health every second by @thomasjiangcy with @sentry-junior in [#5663](https://github.com/getsentry/junior/pull/5663)

## 0.342.0

### Breaking Changes 🛠

- (plugin-api) Rename Conversation to Thread in the plugin API by @dcramer with @sentry-junior in [#5645](https://github.com/getsentry/junior/pull/5645)

### New Features ✨

#### iOS

- Send while dictating, lock dictation, and add Prompt Junior for Siri by @armcknight with @sentry-junior and @claude in [#5628](https://github.com/getsentry/junior/pull/5628)
- Attach photos in the composer and share images to Junior by @armcknight with @sentry-junior and @claude in [#5627](https://github.com/getsentry/junior/pull/5627)

#### Other

- (agent) Read model spend with the System tools by @sentry-junior in [#5638](https://github.com/getsentry/junior/pull/5638)
- (artifacts) Pick the published version from the dev preview panel by @thomasjiangcy with @sentry-junior in [#5622](https://github.com/getsentry/junior/pull/5622)
- (auth) Issue OAuth tokens for the REST API to the iOS app by @armcknight with @sentry-junior in [#4298](https://github.com/getsentry/junior/pull/4298)
- (dashboard) Open artifacts on their live version, and edit on demand by @thomasjiangcy with @sentry-junior in [#5656](https://github.com/getsentry/junior/pull/5656)
- (github) Open drafts on the default branch by default by @BYK with @sentry-junior in [#5532](https://github.com/getsentry/junior/pull/5532)
- (model) Keep a history on the AI Gateway provider that holds its cache by @BYK with @sentry-junior in [#5644](https://github.com/getsentry/junior/pull/5644)

### Bug Fixes 🐛

#### iOS

- Settings as a card, Ask Junior over the drawer, and no focus after a swipe back by @armcknight with @sentry-junior and @claude in [#5646](https://github.com/getsentry/junior/pull/5646)
- Label every TestFlight build with its build number by @armcknight with @sentry-junior in [#5642](https://github.com/getsentry/junior/pull/5642)
- Call servers from before 0.341.0 by their Conversation names by @armcknight with @sentry-junior in [#5640](https://github.com/getsentry/junior/pull/5640)

#### Other

- (agent) Keep the final reply when AGENTS.md changes after it by @jan-auer with @sentry-junior in [#5623](https://github.com/getsentry/junior/pull/5623)
- (artifacts) Offer a new tab when the preview frame cannot sign in by @thomasjiangcy with @sentry-junior in [#5647](https://github.com/getsentry/junior/pull/5647)

### Documentation 📚

- Say Thread instead of Conversation in public docs by @dcramer with @sentry-junior in [#5655](https://github.com/getsentry/junior/pull/5655)

### Internal Changes 🔧

- (dashboard) Say Thread instead of Conversation in dashboard copy by @dcramer with @sentry-junior in [#5654](https://github.com/getsentry/junior/pull/5654)
- (ios) Drop the Conversation names for servers before 0.341.0 by @armcknight with @sentry-junior in [#5641](https://github.com/getsentry/junior/pull/5641)
- (parity) Record sign-off on core intended differences by @thomasjiangcy with @sentry-junior in [#5660](https://github.com/getsentry/junior/pull/5660)
- (slack) Rename SlackConversation names to Slack channel and Thread names by @dcramer with @sentry-junior in [#5657](https://github.com/getsentry/junior/pull/5657)

## 0.341.0

### New Features ✨

#### Dashboard

- Drop files anywhere on a Conversation into its composer by @joshcirre with @sentry-junior in [#5633](https://github.com/getsentry/junior/pull/5633)
- Open the composer menus on a bare trigger, and on / for skills by @joshcirre with @sentry-junior in [#5525](https://github.com/getsentry/junior/pull/5525)

#### Other

- (agent) Read the System page numbers with deferred tools by @BYK with @sentry-junior in [#5635](https://github.com/getsentry/junior/pull/5635)
- (ios) Trace Junior calls and name screens in Sentry by @armcknight with @sentry-junior in [#5625](https://github.com/getsentry/junior/pull/5625)

### Bug Fixes 🐛

#### GitHub

- Resolve the review thread when feedback marks it addressed by @BYK with @sentry-junior in [#5531](https://github.com/getsentry/junior/pull/5531)
- Fix merge conflicts on drafts too by @BYK with @sentry-junior in [#5629](https://github.com/getsentry/junior/pull/5629)

#### Tools

- List the same tools on every Turn of every kind by @dcramer with @sentry-junior in [#5607](https://github.com/getsentry/junior/pull/5607)
- Stop listing disabled tools in every Turn's context by @dcramer with @sentry-junior in [#5603](https://github.com/getsentry/junior/pull/5603)

#### Other

- (ios) Open the drawer with an edge swipe on iPad, and show a sent message by @armcknight with @sentry-junior in [#5576](https://github.com/getsentry/junior/pull/5576)
- (mcp) Save binary MCP resources in the Sandbox by @BYK with @sentry-junior in [#5631](https://github.com/getsentry/junior/pull/5631)
- (notion) Read page images and files with get-file-content by @BYK with @sentry-junior in [#5632](https://github.com/getsentry/junior/pull/5632)
- (prompt) Name the people that a request mentions by @BYK with @sentry-junior in [#5637](https://github.com/getsentry/junior/pull/5637)
- (steering) Restore the no-sleep rule for watched events by @dcramer with @sentry-junior in [#5636](https://github.com/getsentry/junior/pull/5636)

### Internal Changes 🔧

- (api) Rename Conversation to Thread in the REST and MCP API by @dcramer and @armcknight with @sentry-junior in [#5615](https://github.com/getsentry/junior/pull/5615)
- (ios) Remove the promote workflow, and keep each beta's external notes by @armcknight with @sentry-junior in [#5457](https://github.com/getsentry/junior/pull/5457)
- Point leftover Conversation paths and names at their Thread renames by @sentry-junior in [#5626](https://github.com/getsentry/junior/pull/5626)

## 0.340.0

### New Features ✨

- (artifacts) Add a Routing Middleware entry for artifact files by @thomasjiangcy with @sentry-junior in [#5619](https://github.com/getsentry/junior/pull/5619)
- (github) Publish sandbox images in GitHub text by @BYK with @sentry-junior in [#5530](https://github.com/getsentry/junior/pull/5530)
- (mcp) Connect a tool's provider from callMcpTool by @BYK with @sentry-junior in [#5535](https://github.com/getsentry/junior/pull/5535)
- (sandbox) Record CPU and memory use on bash spans by @thomasjiangcy with @sentry-junior in [#5613](https://github.com/getsentry/junior/pull/5613)
- (skills) Load invoked skills before the first step by @BYK with @sentry-junior in [#5543](https://github.com/getsentry/junior/pull/5543)
- (workspaces) Switch in code when a pending Workspace snapshot is ready by @BYK with @sentry-junior in [#5537](https://github.com/getsentry/junior/pull/5537)

### Bug Fixes 🐛

#### Sandbox

- Keep the keepalive deadline one interval from now by @BYK with @sentry-junior in [#5620](https://github.com/getsentry/junior/pull/5620)
- Stop every sandbox acquisition step when its caller aborts by @thomasjiangcy with @sentry-junior in [#5618](https://github.com/getsentry/junior/pull/5618)

#### Other

- (core) Keep one hold wake per Conversation while main's Run lasts by @thomasjiangcy with @sentry-junior in [#5616](https://github.com/getsentry/junior/pull/5616)
- (dashboard) Keep the subject of a card on a page load, so a dev preview opens by @thomasjiangcy with @sentry-junior in [#5617](https://github.com/getsentry/junior/pull/5617)
- (github) Read GitHub once per burst for next actions and commit check values by @BYK with @sentry-junior in [#5570](https://github.com/getsentry/junior/pull/5570)
- (slack) Read blocks that a message's text leaves out by @thomasjiangcy with @sentry-junior in [#5621](https://github.com/getsentry/junior/pull/5621)

### Internal Changes 🔧

- (deps) Bump Sentry JavaScript SDK to 11.27.0 by @sentry-junior in [#5624](https://github.com/getsentry/junior/pull/5624)
- (logging) Add trace ids and deployment identity only to console lines by @mydea with @sentry-junior in [#5585](https://github.com/getsentry/junior/pull/5585)
- (skills) Drop steering text that code already handles by @BYK with @sentry-junior in [#5533](https://github.com/getsentry/junior/pull/5533)
- (telemetry) Stop binding the incoming request to the log context by @mydea with @sentry-junior in [#5582](https://github.com/getsentry/junior/pull/5582)

## 0.339.0

### New Features ✨

#### Dashboard

- Keep unsent preview comments across reloads by @thomasjiangcy with @sentry-junior in [#5614](https://github.com/getsentry/junior/pull/5614)
- Keep the open dev preview in the URL by @sentry-junior in [#5612](https://github.com/getsentry/junior/pull/5612)
- Start a stopped dev preview when its panel opens by @thomasjiangcy with @sentry-junior in [#5610](https://github.com/getsentry/junior/pull/5610)
- List a Conversation's artifacts in Details by @thomasjiangcy with @sentry-junior in [#5605](https://github.com/getsentry/junior/pull/5605)
- Comment on selections in the dev preview by @sentry-junior in [#5589](https://github.com/getsentry/junior/pull/5589)

#### Other

- (artifacts) Let a viewer start a stopped dev preview again by @sentry-junior in [#5608](https://github.com/getsentry/junior/pull/5608)
- (lead) Give the Lead a root's tools and rewrite its prompt by @dcramer with @sentry-junior in [#5596](https://github.com/getsentry/junior/pull/5596)
- (limits) Rate-limit automated Turns per hour, not in a row by @dcramer with @sentry-junior in [#5600](https://github.com/getsentry/junior/pull/5600)
- (spaces) Let a person pick a Lead root when they create a Space by @dcramer with @sentry-junior in [#5599](https://github.com/getsentry/junior/pull/5599)
- (tools) Run the tool calls of a model message at the same time by @thomasjiangcy with @sentry-junior in [#5604](https://github.com/getsentry/junior/pull/5604)

### Bug Fixes 🐛

- (hex) Give hex_runQuery an internal Guardian target by @dcramer with @sentry-junior in [#5594](https://github.com/getsentry/junior/pull/5594)
- (retention) Keep a source while a Quick question reads its history by @dcramer with @sentry-junior in [#5595](https://github.com/getsentry/junior/pull/5595)

### Documentation 📚

- Say Thread instead of Conversation in TERMINOLOGY and design by @sentry-junior in [#5606](https://github.com/getsentry/junior/pull/5606)

### Internal Changes 🔧

- (conversations) Make forks core, and Quick questions one use of them by @dcramer with @sentry-junior in [#5598](https://github.com/getsentry/junior/pull/5598)
- Rename Conversation code names and paths to Thread by @dcramer with @sentry-junior in [#5602](https://github.com/getsentry/junior/pull/5602)

## 0.338.0

### Breaking Changes 🛠

- (hex) Run Hex threads and wait for them in hex_runQuery by @BYK with @sentry-junior in [#5540](https://github.com/getsentry/junior/pull/5540)

### New Features ✨

#### Artifacts

- Carry artifact comments on web messages by @thomasjiangcy with @sentry-junior in [#5587](https://github.com/getsentry/junior/pull/5587)
- Pass the dashboard origin to the dev preview by @thomasjiangcy with @sentry-junior in [#5586](https://github.com/getsentry/junior/pull/5586)
- Keep a dev preview's sandbox running while people view it by @sentry-junior in [#5584](https://github.com/getsentry/junior/pull/5584)
- Relay a dev preview's hot reload socket to its dev server by @thomasjiangcy with @sentry-junior in [#5580](https://github.com/getsentry/junior/pull/5580)
- Add a tool that opens a dev preview of an artifact by @sentry-junior in [#5579](https://github.com/getsentry/junior/pull/5579)
- Proxy a dev host to its preview's dev server by @thomasjiangcy with @sentry-junior in [#5577](https://github.com/getsentry/junior/pull/5577)

#### Dashboard

- Open an artifact's dev preview in the side panel by @thomasjiangcy with @sentry-junior in [#5581](https://github.com/getsentry/junior/pull/5581)
- Open New conversation with the N key by @juraj-blahunka with @sentry-junior in [#5493](https://github.com/getsentry/junior/pull/5493)

#### Other

- (github) Publish merge conflicts that Junior's push leaves by @BYK with @sentry-junior in [#5539](https://github.com/getsentry/junior/pull/5539)
- (maintenance) Run the self-update fixed steps from a bundled script by @BYK with @sentry-junior in [#5536](https://github.com/getsentry/junior/pull/5536)
- (telemetry) Record the size of the tool result text the model reads by @BYK with @sentry-junior in [#5517](https://github.com/getsentry/junior/pull/5517)

### Bug Fixes 🐛

#### GitHub

- Drop the request_review param and the stale draft clause by @BYK with @sentry-junior in [#5541](https://github.com/getsentry/junior/pull/5541)
- Batch the merge conflict heartbeat's history reads by @BYK with @sentry-junior in [#5569](https://github.com/getsentry/junior/pull/5569)

#### Telemetry

- Give plugin redirects a tool error reason by @BYK with @sentry-junior in [#5515](https://github.com/getsentry/junior/pull/5515)
- Name what started an Automation run on its spans by @BYK with @sentry-junior in [#5514](https://github.com/getsentry/junior/pull/5514)

#### Other

- (dashboard) Reset copy button status after 3 seconds by @joshcirre with @sentry-junior in [#5526](https://github.com/getsentry/junior/pull/5526)
- (google) Let guests edit older Calendar events on any update by @BYK with @sentry-junior in [#5568](https://github.com/getsentry/junior/pull/5568)
- (sandbox) Kill a stopped command's whole process tree on Vercel by @thomasjiangcy with @sentry-junior in [#5578](https://github.com/getsentry/junior/pull/5578)

### Internal Changes 🔧

#### Telemetry

- Keep log context only in the Sentry scope by @mydea with @sentry-junior in [#5571](https://github.com/getsentry/junior/pull/5571)
- Bind span context with Sentry scope attributes by @mydea with @sentry-junior in [#5491](https://github.com/getsentry/junior/pull/5491)

#### Other

- (dashboard) Hold later To do pages before counting the first page by @BYK with @sentry-junior in [#5575](https://github.com/getsentry/junior/pull/5575)
- (ios) Upload TestFlight betas on server releases, not main pushes by @armcknight with @sentry-junior in [#5574](https://github.com/getsentry/junior/pull/5574)

## 0.337.0

### New Features ✨

#### Artifacts

- Show a published artifact as a card by @thomasjiangcy with @sentry-junior in [#5564](https://github.com/getsentry/junior/pull/5564)
- Name the artifacts repository and publish only from it by @thomasjiangcy with @sentry-junior in [#5562](https://github.com/getsentry/junior/pull/5562)

#### iOS

- Show the running Turn's latest reasoning in the transcript by @armcknight with @sentry-junior in [#3924](https://github.com/getsentry/junior/pull/3924)
- Open the drawer with an edge swipe on the phone by @armcknight with @sentry-junior and @claude in [#5560](https://github.com/getsentry/junior/pull/5560)
- Paste images into the composer and send them over MCP by @armcknight with @sentry-junior and @claude in [#5556](https://github.com/getsentry/junior/pull/5556)
- Show listening Junior without focus, focus on a composer tap, and type while dictating by @armcknight with @sentry-junior and @claude in [#5553](https://github.com/getsentry/junior/pull/5553)
- Load earlier messages and more Inbox items as the reader scrolls by @armcknight with @sentry-junior and @claude in [#5554](https://github.com/getsentry/junior/pull/5554)
- Keep the server version in the drawer current by @armcknight with @sentry-junior in [#4246](https://github.com/getsentry/junior/pull/4246)

#### Other

- (mcp) Return needsViewer on Inbox items and cap the iOS badge at 50+ by @armcknight with @sentry-junior in [#4152](https://github.com/getsentry/junior/pull/4152)

### Bug Fixes 🐛

#### iOS

- Match each screen corner, and read them again on iPhone Duo's other display by @armcknight with @sentry-junior and @claude in [#5565](https://github.com/getsentry/junior/pull/5565)
- Let the side edge swipes start on iPhone Duo's inner display by @armcknight with @sentry-junior in [#5566](https://github.com/getsentry/junior/pull/5566)
- Show profile photos in the transcript by @armcknight with @sentry-junior in [#3923](https://github.com/getsentry/junior/pull/3923)
- Keep the composer above the keyboard on the phone by @armcknight with @sentry-junior in [#5563](https://github.com/getsentry/junior/pull/5563)
- Show Ask Junior as a card with the home composer by @armcknight with @sentry-junior and @claude in [#5548](https://github.com/getsentry/junior/pull/5548)

#### Other

- (artifacts) Send signed-out people to sign-in from an artifact host by @thomasjiangcy with @sentry-junior in [#5558](https://github.com/getsentry/junior/pull/5558)
- (google) Let guests edit Calendar events that Junior creates by @BYK with @sentry-junior in [#5557](https://github.com/getsentry/junior/pull/5557)

### Internal Changes 🔧

- (junior) Shard the integration tests into four jobs by @thomasjiangcy with @sentry-junior in [#5559](https://github.com/getsentry/junior/pull/5559)
- Remove test coverage collection and Codecov uploads by @thomasjiangcy with @sentry-junior in [#5422](https://github.com/getsentry/junior/pull/5422)

## 0.336.0

### New Features ✨

#### Artifacts

- Add tools that create, publish, and unpublish artifacts by @thomasjiangcy with @sentry-junior in [#5550](https://github.com/getsentry/junior/pull/5550)
- Serve published artifacts on their hosts by @sentry-junior in [#5542](https://github.com/getsentry/junior/pull/5542)
- Sign people in to artifact hosts by @thomasjiangcy with @sentry-junior in [#5501](https://github.com/getsentry/junior/pull/5501)
- Add the upload of a build output by @sentry-junior in [#5497](https://github.com/getsentry/junior/pull/5497)
- Add tables for artifacts and their versions by @thomasjiangcy with @sentry-junior in [#5487](https://github.com/getsentry/junior/pull/5487)

#### Dashboard

- Mark Slack and Automation rows in In flight by @dcramer with @sentry-junior in [#5547](https://github.com/getsentry/junior/pull/5547)
- Attach a long text paste as a file by @joshcirre with @sentry-junior in [#5407](https://github.com/getsentry/junior/pull/5407)

#### iOS

- Let Send stop dictation and send the final text by @armcknight with @sentry-junior in [#5462](https://github.com/getsentry/junior/pull/5462)
- Show linked work in conversation details and the transcript by @armcknight with @sentry-junior and @claude in [#5467](https://github.com/getsentry/junior/pull/5467)
- Open dashboard and event links in the default browser by @armcknight with @sentry-junior in [#5466](https://github.com/getsentry/junior/pull/5466)
- Composer zen mode by @armcknight with @sentry-junior and @claude in [#5461](https://github.com/getsentry/junior/pull/5461)

#### Other

- (agents) Give a fork child its parent's calling message on core by @dcramer with @sentry-junior in [#5545](https://github.com/getsentry/junior/pull/5545)
- (events) End every Watch on a resource when a terminal Event arrives by @BYK with @sentry-junior in [#5519](https://github.com/getsentry/junior/pull/5519)
- (sentry) Show which account a Sentry sign-in connects by @joshcirre with @sentry-junior in [#5507](https://github.com/getsentry/junior/pull/5507)

### Bug Fixes 🐛

#### Agents

- List one tool set for roots, Threads, and child agents by @sentry-junior in [#5551](https://github.com/getsentry/junior/pull/5551)
- Pick a fork child's History base at the spawn call by @dcramer with @sentry-junior in [#5504](https://github.com/getsentry/junior/pull/5504)

#### GitHub

- Read a commit's check suites once per burst by @BYK with @sentry-junior in [#5521](https://github.com/getsentry/junior/pull/5521)
- Check merge conflicts in the pull request patch by @BYK with @sentry-junior in [#5520](https://github.com/getsentry/junior/pull/5520)
- Sync a burst of check suites on one pull request once by @BYK with @sentry-junior in [#5512](https://github.com/getsentry/junior/pull/5512)
- Take check suite draft state from the cached pull request by @BYK with @sentry-junior in [#5511](https://github.com/getsentry/junior/pull/5511)
- Stop draft-only Watch events once the pull request is ready by @BYK with @sentry-junior in [#5452](https://github.com/getsentry/junior/pull/5452)

#### iOS

- Stay on the Conversations list after starting a Conversation by @armcknight with @sentry-junior in [#5459](https://github.com/getsentry/junior/pull/5459)
- Show listening Junior in the Ask Junior sheet by @armcknight with @sentry-junior in [#5458](https://github.com/getsentry/junior/pull/5458)

#### Other

- (artifacts) Refuse to publish a commit older than the published one by @thomasjiangcy with @sentry-junior in [#5552](https://github.com/getsentry/junior/pull/5552)
- (events) Say how watches and event automations differ where searchTools shows it by @BYK with @sentry-junior in [#5508](https://github.com/getsentry/junior/pull/5508)
- (linear) Add the agent line to the Linear request footer by @BYK with @sentry-junior in [#5529](https://github.com/getsentry/junior/pull/5529)
- (search) Do not cut an emoji in half in embedding text by @thomasjiangcy with @sentry-junior in [#5499](https://github.com/getsentry/junior/pull/5499)
- (tests) Stop resetting modules in integration tests by @BYK with @sentry-junior in [#5527](https://github.com/getsentry/junior/pull/5527)

### Internal Changes 🔧

#### Evals

- Let the parent resend the request after a child's block by @BYK with @sentry-junior in [#5516](https://github.com/getsentry/junior/pull/5516)
- Save update-doc changes in the eval docs fixture by @BYK with @sentry-junior in [#5506](https://github.com/getsentry/junior/pull/5506)
- Rerun the eval-oauth identity check after authorization completes by @BYK with @sentry-junior in [#5503](https://github.com/getsentry/junior/pull/5503)

#### GitHub

- Share the 5 s task window of debounced tasks by @BYK with @sentry-junior in [#5523](https://github.com/getsentry/junior/pull/5523)
- Finish Junior's drafts in code, not in a Turn by @BYK with @sentry-junior in [#5450](https://github.com/getsentry/junior/pull/5450)

#### Other

- (guardian) Keep two near-miss cases on their own rule by @dcramer with @sentry-junior in [#5305](https://github.com/getsentry/junior/pull/5305)
- (ios) Drop the UI journey tests, and skip unchanged JuniorKit tests by @armcknight with @sentry-junior in [#5475](https://github.com/getsentry/junior/pull/5475)
- (lint) Time out a hung lint run after 10 minutes by @armcknight with @sentry-junior in [#5538](https://github.com/getsentry/junior/pull/5538)
- (mcp) Return previews for all but the top searchMcpTools match by @BYK with @sentry-junior in [#5414](https://github.com/getsentry/junior/pull/5414)
- (parity) Keep stop polls out of the stopped-parent note case by @BYK with @sentry-junior in [#5518](https://github.com/getsentry/junior/pull/5518)
- (search) Prove the event index moves past an emoji at the embedding cut by @BYK with @sentry-junior in [#5509](https://github.com/getsentry/junior/pull/5509)

### Other

- impr(ios): jr dictation animation by @armcknight with @sentry-junior and @claude in [#5549](https://github.com/getsentry/junior/pull/5549)

## 0.335.0

### New Features ✨

#### Telemetry

- Use Sentry vercelAIIntegration for AI SDK spans by @mydea with @sentry-junior in [#3558](https://github.com/getsentry/junior/pull/3558)
- Use Sentry piAiIntegration for gen_ai.chat spans by @mydea with @sentry-junior in [#3555](https://github.com/getsentry/junior/pull/3555)

#### Other

- (dashboard) Show the reply selection menu for one word by @thomasjiangcy with @sentry-junior in [#5469](https://github.com/getsentry/junior/pull/5469)

### Bug Fixes 🐛

- (core) Run the steps after a Turn once its replies are sent by @thomasjiangcy with @sentry-junior in [#5420](https://github.com/getsentry/junior/pull/5420)
- (dashboard) Size the composer Send and Stop buttons to their labels by @szokeasaurusrex with @sentry-junior in [#5485](https://github.com/getsentry/junior/pull/5485)
- (slack) Keep a web Turn's files out of the Slack thread by @thomasjiangcy with @sentry-junior in [#5465](https://github.com/getsentry/junior/pull/5465)
- (telemetry) Name the agent on each model call span by @dcramer with @sentry-junior in [#5468](https://github.com/getsentry/junior/pull/5468)

### Internal Changes 🔧

#### Core

- Replace the compaction hook with a beforeModelCall hook by @thomasjiangcy with @sentry-junior in [#5482](https://github.com/getsentry/junior/pull/5482)
- Skip the Markdown parse of a reply with no thinking block by @thomasjiangcy with @sentry-junior in [#5486](https://github.com/getsentry/junior/pull/5486)

#### Dashboard

- Merge four more E2E tests into the test on the same page by @dcramer with @sentry-junior in [#5479](https://github.com/getsentry/junior/pull/5479)
- Check the phone Space header in the phone Lead test by @sentry-junior in [#5481](https://github.com/getsentry/junior/pull/5481)
- Merge two more E2E tests into the test on the same page by @sentry-junior in [#5480](https://github.com/getsentry/junior/pull/5480)
- Close each link sweep step's hover card before the next by @sentry-junior in [#5477](https://github.com/getsentry/junior/pull/5477)
- Cut and merge E2E tests that repeat other coverage by @dcramer with @sentry-junior in [#5471](https://github.com/getsentry/junior/pull/5471)
- Shoot linked object cards in three page loads by @dcramer with @sentry-junior in [#5473](https://github.com/getsentry/junior/pull/5473)

#### Deps

- Bump Sentry JavaScript SDK to 11.25.0 by @andreiborza with @sentry-junior in [#5489](https://github.com/getsentry/junior/pull/5489)
- Bump Sentry JavaScript SDK to 11.24.0 by @mydea with @sentry-junior in [#5488](https://github.com/getsentry/junior/pull/5488)

#### Evals

- Run evals on eval changes, labels, and a daily schedule by @dcramer with @sentry-junior in [#5464](https://github.com/getsentry/junior/pull/5464)
- Install the GitHub plugin in the GitHub review skill invocation case by @thomasjiangcy with @sentry-junior in [#5428](https://github.com/getsentry/junior/pull/5428)

#### Parity

- Name what a drain still waits for when it times out by @thomasjiangcy with @sentry-junior in [#5483](https://github.com/getsentry/junior/pull/5483)
- Cover the remaining gap and untested rows on both engines by @thomasjiangcy with @sentry-junior in [#5476](https://github.com/getsentry/junior/pull/5476)

#### Telemetry

- Label stopped core wakes and name their Turn by @thomasjiangcy with @sentry-junior in [#5484](https://github.com/getsentry/junior/pull/5484)
- Label cache warmups by engine and cover core tool waits by @thomasjiangcy with @sentry-junior in [#5472](https://github.com/getsentry/junior/pull/5472)

#### Other

- (chat) Skip the Markdown parse of a reply with no thinking block by @thomasjiangcy with @sentry-junior in [#5478](https://github.com/getsentry/junior/pull/5478)
- (files) Rename conversation artifacts to files by @thomasjiangcy with @sentry-junior in [#5490](https://github.com/getsentry/junior/pull/5490)
- (ios) Record the commit in each screenshot artifact by @armcknight with @sentry-junior in [#5456](https://github.com/getsentry/junior/pull/5456)
- Skip unrelated CI jobs for lint-only, prose, and other-workflow changes by @dcramer with @sentry-junior in [#5463](https://github.com/getsentry/junior/pull/5463)
- Move workflows back to GitHub-hosted runners by @dcramer with @sentry-junior in [#5460](https://github.com/getsentry/junior/pull/5460)

## 0.334.0

### Breaking Changes 🛠

- (build) Split botName from botSlackName by @dcramer with @sentry-junior in [#5434](https://github.com/getsentry/junior/pull/5434)
- (guardian) Remove the current Guardian by @dcramer with @sentry-junior in [#5392](https://github.com/getsentry/junior/pull/5392)
- (ios) Add dictation to the composer and require iOS 26 by @armcknight with @sentry-junior and @claude in [#5444](https://github.com/getsentry/junior/pull/5444)

### New Features ✨

#### iOS

- Report unexpected Junior API failures to Sentry by @armcknight with @sentry-junior in [#5449](https://github.com/getsentry/junior/pull/5449)
- Add a Junior, Sentry, and Seer sticker pack for Messages by @armcknight with @sentry-junior in [#5445](https://github.com/getsentry/junior/pull/5445)
- Add an Ask Junior App Shortcut that starts a Conversation by voice by @armcknight with @sentry-junior in [#5442](https://github.com/getsentry/junior/pull/5442)
- Add copy, copy-link, and reply rating buttons to messages by @armcknight with @sentry-junior in [#5437](https://github.com/getsentry/junior/pull/5437)
- Promote a TestFlight build to External Testers from GitHub Actions by @armcknight with @sentry-junior in [#5265](https://github.com/getsentry/junior/pull/5265)

#### Telemetry

- Record a reason code for tool input errors by @BYK with @sentry-junior in [#5412](https://github.com/getsentry/junior/pull/5412)
- Name what started a Turn on its spans by @BYK with @sentry-junior in [#5416](https://github.com/getsentry/junior/pull/5416)

#### Other

- (conversations) Name the person and root behind agent messages by @dcramer with @sentry-junior in [#5401](https://github.com/getsentry/junior/pull/5401)
- (dashboard) Show three dashes as a rule in the composer by @joshcirre with @sentry-junior in [#5400](https://github.com/getsentry/junior/pull/5400)
- (github) Show a queued pull request in the warning tone by @thomasjiangcy with @sentry-junior in [#5366](https://github.com/getsentry/junior/pull/5366)
- (related-work) Share related work between the first request and createPullRequest by @JoshuaKGoldberg and @dcramer with @sentry-junior in [#5436](https://github.com/getsentry/junior/pull/5436)
- (spaces) Serve updateSpace to the agent and over MCP by @dcramer with @sentry-junior in [#5379](https://github.com/getsentry/junior/pull/5379)
- (tools) Return web URLs for objects that tools read or change by @sentry-junior in [#5430](https://github.com/getsentry/junior/pull/5430)

### Bug Fixes 🐛

#### Dashboard

- Keep buttons, dialogs, toasts, and banners from moving the page by @dcramer with @sentry-junior in [#5451](https://github.com/getsentry/junior/pull/5451)
- Open row menus with every row known from the start by @dcramer with @sentry-junior in [#5438](https://github.com/getsentry/junior/pull/5438)
- Mark transcript messages by their own source by @thomasjiangcy with @sentry-junior in [#5380](https://github.com/getsentry/junior/pull/5380)
- Show a Quick question as soon as it is sent by @thomasjiangcy with @sentry-junior in [#5382](https://github.com/getsentry/junior/pull/5382)

#### GitHub

- Wake a draft's Watch once per head commit when its checks finish by @BYK with @sentry-junior in [#5411](https://github.com/getsentry/junior/pull/5411)
- Link GitHub objects only with URLs from tools and events by @dcramer with @sentry-junior in [#5427](https://github.com/getsentry/junior/pull/5427)
- Name the exact next call when bash clones a GitHub repo by @BYK with @sentry-junior in [#5410](https://github.com/getsentry/junior/pull/5410)
- Keep a queued pull request queued after a REST read by @sentry-junior in [#5367](https://github.com/getsentry/junior/pull/5367)

#### iOS

- Decode nextCursor from MCP searchInboxItems by @sentry-junior in [#5293](https://github.com/getsentry/junior/pull/5293)
- Pass the platform when the promote lane distributes a build by @armcknight with @sentry-junior in [#5402](https://github.com/getsentry/junior/pull/5402)
- Start External Testers notes at the last external build's version by @armcknight with @sentry-junior in [#5398](https://github.com/getsentry/junior/pull/5398)

#### Other

- (agent) Keep the yield boundary when a timeout ends the same step by @BYK with @sentry-junior in [#5426](https://github.com/getsentry/junior/pull/5426)
- (agents) Keep child agents' Slack writes out of the root thread by @dcramer with @sentry-junior in [#5384](https://github.com/getsentry/junior/pull/5384)
- (conversations) Return text and structured tool calls when paging conversation events by @thomasjiangcy with @sentry-junior in [#5369](https://github.com/getsentry/junior/pull/5369)
- (guardian) Count a skill's provider calls as part of the requested work by @sentry-junior in [#5383](https://github.com/getsentry/junior/pull/5383)
- (inbox) Drop model-chosen assignees from Inbox tools by @dcramer with @sentry-junior in [#5393](https://github.com/getsentry/junior/pull/5393)
- (prompt) Keep a multi-line skill description on one line by @sentry-junior in [#5417](https://github.com/getsentry/junior/pull/5417)
- (sandbox) Drop the echoed command and default fields from bash result text by @BYK with @sentry-junior in [#5413](https://github.com/getsentry/junior/pull/5413)
- (telemetry) Record cache tokens on AI SDK side calls by @BYK with @sentry-junior in [#5408](https://github.com/getsentry/junior/pull/5408)
- (watches) Tell the agent that a Watch report goes in its reply by @BYK with @sentry-junior in [#5421](https://github.com/getsentry/junior/pull/5421)

### Documentation 📚

#### Design

- Drop gaps and wording that recent Guardian, Inbox, and Space changes made false by @dcramer with @sentry-junior in [#5429](https://github.com/getsentry/junior/pull/5429)
- Update Inbox gaps for agent assignees by @dcramer with @sentry-junior in [#5399](https://github.com/getsentry/junior/pull/5399)

#### Guardian

- Match the deny list to Guardian's two deny rules by @dcramer with @sentry-junior in [#5435](https://github.com/getsentry/junior/pull/5435)
- Say that any person in the Conversation can authorize by @dcramer with @sentry-junior in [#5433](https://github.com/getsentry/junior/pull/5433)

### Internal Changes 🔧

#### Conversations

- Use queued-messages and /api/attachment-uploads paths by @dcramer with @sentry-junior in [#5385](https://github.com/getsentry/junior/pull/5385)
- Replace setConversationSubscription with joinConversation by @dcramer with @sentry-junior in [#5381](https://github.com/getsentry/junior/pull/5381)

#### iOS

- Take manual-run screenshots of a given commit, on the largest iPhone by @armcknight with @sentry-junior in [#5443](https://github.com/getsentry/junior/pull/5443)
- Write TestFlight notes in the in-app changelog's format by @armcknight with @sentry-junior in [#5440](https://github.com/getsentry/junior/pull/5440)

#### Slack

- Name Slack thread code SlackThread by @dcramer and @armcknight with @sentry-junior in [#5404](https://github.com/getsentry/junior/pull/5404)
- Read 25 channel messages by default and trim their fields by @BYK with @sentry-junior in [#5415](https://github.com/getsentry/junior/pull/5415)

#### Other

- (automations) Fail when an Automation tool exists on one surface only by @sentry-junior in [#5283](https://github.com/getsentry/junior/pull/5283)
- (compaction) Use a 100k window for the steering measured-size case by @thomasjiangcy with @sentry-junior in [#5396](https://github.com/getsentry/junior/pull/5396)
- (connections) Move Connections into src/connections with one operation per file by @dcramer with @sentry-junior in [#5390](https://github.com/getsentry/junior/pull/5390)
- (core) Move shared helpers out of the Turn engine by @thomasjiangcy with @sentry-junior in [#5406](https://github.com/getsentry/junior/pull/5406)
- (dashboard) Do not refetch the Conversation feed on focus by @BYK with @sentry-junior in [#5432](https://github.com/getsentry/junior/pull/5432)
- (evals) Follow the clone redirect without a tool search by @sentry-junior in [#5418](https://github.com/getsentry/junior/pull/5418)
- (integration) Cut fixture time in compaction, Slack 429, and engine tests by @thomasjiangcy with @sentry-junior in [#5425](https://github.com/getsentry/junior/pull/5425)
- (junior) Start the test clock at the minute so Date never leads Postgres by @thomasjiangcy with @sentry-junior in [#5394](https://github.com/getsentry/junior/pull/5394)
- (people) Move People into src/people with one operation per file by @dcramer with @sentry-junior in [#5388](https://github.com/getsentry/junior/pull/5388)
- (postgres) Leave empty test databases for teardown to drop by @thomasjiangcy with @sentry-junior in [#5395](https://github.com/getsentry/junior/pull/5395)
- (prompt) List skills as name and description lines by @BYK with @sentry-junior in [#5409](https://github.com/getsentry/junior/pull/5409)
- (release) Turn off Craft AI changelog summaries by @BYK with @sentry-junior in [#5397](https://github.com/getsentry/junior/pull/5397)
- (spaces) Move Spaces into src/spaces with one operation per file by @dcramer with @sentry-junior in [#5386](https://github.com/getsentry/junior/pull/5386)
- (workspaces) Move Workspaces into src/workspaces with one operation per file by @dcramer with @sentry-junior in [#5387](https://github.com/getsentry/junior/pull/5387)
- Batch per-item reads in object cards and sibling agent checks by @BYK with @sentry-junior in [#5424](https://github.com/getsentry/junior/pull/5424)
- Remove integration tests that parity tests already cover by @thomasjiangcy with @sentry-junior in [#5423](https://github.com/getsentry/junior/pull/5423)
- Delete exports, fixtures, and dashboard components that nothing uses by @dcramer with @sentry-junior in [#5405](https://github.com/getsentry/junior/pull/5405)
- Fix references left stale by the feature moves and Guardian removal by @dcramer with @sentry-junior in [#5403](https://github.com/getsentry/junior/pull/5403)

## 0.333.0

Users get simpler Inbox storage, selectable Turn engines with fallback handling, corrected attribution and gated flows, more responsive Inbox cards, and clean refreshes for closed-card Answers.

### New Features ✨

- (inbox) Drop the Inbox item title column by @BYK with @sentry-junior in [#5371](https://github.com/getsentry/junior/pull/5371)
- (turn-engine) Let a Slack channel or a Space choose its Turn engine by @thomasjiangcy with @sentry-junior in [#5377](https://github.com/getsentry/junior/pull/5377)

### Bug Fixes 🐛

Core attribution and gated Turn flow are corrected, while Inbox cards respond better and closed-card Answers refresh cleanly.

- (cache-warming) Do not start an idle period at a gated core Turn's text stop by @BYK and @thomasjiangcy with @sentry-junior in [#5309](https://github.com/getsentry/junior/pull/5309)
- (core) Store each input's visible message the way main does by @thomasjiangcy with @sentry-junior in [#5375](https://github.com/getsentry/junior/pull/5375)
- (dashboard) Fix minor UI defects by @BYK with @sentry-junior in [#5376](https://github.com/getsentry/junior/pull/5376)
- (inbox) Skip the closed note on the Answer button of a closed card by @sentry-junior in [#5139](https://github.com/getsentry/junior/pull/5139)

## 0.332.2

### Bug Fixes 🐛

- (github) Let PR descriptions say what a tests-only change catches by @BYK with @sentry-junior in [#5373](https://github.com/getsentry/junior/pull/5373)
- (history) Skip core's turn_input_read marks in model-history projection by @thomasjiangcy with @sentry-junior in [#5374](https://github.com/getsentry/junior/pull/5374)

## 0.332.1

### Internal Changes 🔧

- (parity) Close remaining compat gaps between main and the core Turn engine by @thomasjiangcy with @sentry-junior in [#5229](https://github.com/getsentry/junior/pull/5229)

## 0.332.0

Junior broadens automation, conversation, security, and API capabilities, fixes deferred-tool and Inbox timing issues, improves documentation, and requires updates for several changed interfaces.

### New Features ✨

Unified APIs, automation controls, inherited conversation history, encrypted Slack actions, Guardian decisions, pagination, sessions, Spaces, and iOS dashboard links expand capabilities.

#### API

- Let each operation define its REST route and OpenAPI entry by @sentry-junior in [#5295](https://github.com/getsentry/junior/pull/5295)
- Let one operation serve REST, MCP, and the agent by @dcramer with @sentry-junior in [#5287](https://github.com/getsentry/junior/pull/5287)

#### Automations

- Let the agent list and restore Automation versions by @dcramer with @sentry-junior in [#5281](https://github.com/getsentry/junior/pull/5281)
- Create Automations over MCP and REST by @dcramer with @sentry-junior in [#5260](https://github.com/getsentry/junior/pull/5260)
- Edit one trigger field and search by state in agent tools by @dcramer with @sentry-junior in [#5244](https://github.com/getsentry/junior/pull/5244)

#### Conversations

- Reuse the source's prompt cache in forks by @thomasjiangcy with @sentry-junior in [#5274](https://github.com/getsentry/junior/pull/5274)
- Read inherited fork history through a History base by @thomasjiangcy with @sentry-junior in [#5240](https://github.com/getsentry/junior/pull/5240)

#### Other

- (core) Run main's public Slack search, and store Slack's action_token only as ciphertext by @thomasjiangcy with @sentry-junior in [#5227](https://github.com/getsentry/junior/pull/5227)
- (github) Log each pull request webhook with its action by @thomasjiangcy with @sentry-junior in [#5279](https://github.com/getsentry/junior/pull/5279)
- (guardian) Let any person in the Conversation authorize by @dcramer with @sentry-junior in [#5352](https://github.com/getsentry/junior/pull/5352)
- (ios) Show Event messages as a link to the dashboard by @armcknight with @sentry-junior in [#5255](https://github.com/getsentry/junior/pull/5255)
- (mcp) List the runs of an Automation by @dcramer with @sentry-junior in [#5284](https://github.com/getsentry/junior/pull/5284)
- (prompt) Keep a Conversation's system prompt while its cache is warm by @BYK with @sentry-junior in [#5181](https://github.com/getsentry/junior/pull/5181)
- (spaces) Turn a root Conversation into a Space and back by @dcramer with @sentry-junior in [#5282](https://github.com/getsentry/junior/pull/5282)

### Bug Fixes 🐛

- (codemode) Raise the script tool declaration budget to 3,500 tokens by @dcramer with @sentry-junior in [#5291](https://github.com/getsentry/junior/pull/5291)
- (dashboard) Wait for the Inbox data's own feed read before an item link opens its row by @thomasjiangcy with @sentry-junior in [#5253](https://github.com/getsentry/junior/pull/5253)

### Documentation 📚

#### Concepts

- Restructure Concepts and add a Just-in-Time Steering page by @dcramer with @sentry-junior in [#5354](https://github.com/getsentry/junior/pull/5354)
- Add a Code Changes concept page by @dcramer with @sentry-junior in [#5353](https://github.com/getsentry/junior/pull/5353)

### Internal Changes 🔧

Junior consolidates API, automation, conversation, and Inbox operations while improving dashboard tests, evaluation coverage, Guardian policy behavior, routing, and runtime configuration.

#### API

- Fail CI on a new hand-written REST route by @dcramer with @sentry-junior in [#5330](https://github.com/getsentry/junior/pull/5330)
- Serve versions, stats, plugin reports, and skill detail from operations by @dcramer with @sentry-junior in [#5331](https://github.com/getsentry/junior/pull/5331)
- Serve every operation from the registry by @dcramer with @sentry-junior in [#5329](https://github.com/getsentry/junior/pull/5329)
- Share the operation annotation hints by @dcramer with @sentry-junior in [#5328](https://github.com/getsentry/junior/pull/5328)
- Serve the personal settings routes from operations by @sentry-junior in [#5325](https://github.com/getsentry/junior/pull/5325)
- Serve the code, location, search, and user page routes from operations by @dcramer with @sentry-junior in [#5326](https://github.com/getsentry/junior/pull/5326)
- Serve the admin routes from operations by @sentry-junior in [#5324](https://github.com/getsentry/junior/pull/5324)

#### Automations

- Move Automations into their own src/automations module by @dcramer with @sentry-junior in [#5334](https://github.com/getsentry/junior/pull/5334)
- Drop the delete helper left by the operation-backed tool by @sentry-junior in [#5349](https://github.com/getsentry/junior/pull/5349)
- Serve the remaining Automation routes from operations by @dcramer with @sentry-junior in [#5314](https://github.com/getsentry/junior/pull/5314)
- Serve searchAutomations from one operation by @sentry-junior in [#5302](https://github.com/getsentry/junior/pull/5302)
- Serve the activate-version agent tool from its operation by @sentry-junior in [#5298](https://github.com/getsentry/junior/pull/5298)
- Serve run-now and delete agent tools from operations by @dcramer with @sentry-junior in [#5297](https://github.com/getsentry/junior/pull/5297)

#### Conversations

- Replace four Conversation write operations with updateConversation by @dcramer with @sentry-junior in [#5363](https://github.com/getsentry/junior/pull/5363)
- Replace the two archive operations with archiveConversations by @dcramer with @sentry-junior in [#5355](https://github.com/getsentry/junior/pull/5355)
- Move Conversations into a top-level module by @dcramer with @sentry-junior in [#5351](https://github.com/getsentry/junior/pull/5351)
- Serve the remaining conversation routes from operations by @dcramer with @sentry-junior in [#5313](https://github.com/getsentry/junior/pull/5313)
- Serve markConversationRead from one operation by @sentry-junior in [#5308](https://github.com/getsentry/junior/pull/5308)

#### Dashboard

- Take the Conversation id from a page route by @BYK with @sentry-junior in [#5259](https://github.com/getsentry/junior/pull/5259)
- Run dashboard tests against real Postgres by @thomasjiangcy with @sentry-junior in [#5241](https://github.com/getsentry/junior/pull/5241)

#### Evals

- Check stored state in the event automation management eval by @thomasjiangcy with @sentry-junior in [#5344](https://github.com/getsentry/junior/pull/5344)
- Upload Sentry Evals results in concurrent batches by @thomasjiangcy with @sentry-junior in [#5336](https://github.com/getsentry/junior/pull/5336)

#### Guardian

- Drop ruleWithoutHold from the agent assessment by @dcramer with @sentry-junior in [#5364](https://github.com/getsentry/junior/pull/5364)
- Simplify the agent Guardian policy by @dcramer with @sentry-junior in [#5361](https://github.com/getsentry/junior/pull/5361)
- Add design cases for false asks seen in production by @dcramer with @sentry-junior in [#5296](https://github.com/getsentry/junior/pull/5296)

#### Inbox

- Move the Inbox into its own src/inbox module by @sentry-junior in [#5333](https://github.com/getsentry/junior/pull/5333)
- Serve the Inbox count and waiting routes from operations by @dcramer with @sentry-junior in [#5317](https://github.com/getsentry/junior/pull/5317)
- Serve the Inbox snooze routes from operations by @sentry-junior in [#5318](https://github.com/getsentry/junior/pull/5318)
- Change nothing on GitHub when a person dismisses a GitHub item by @BYK with @sentry-junior in [#5301](https://github.com/getsentry/junior/pull/5301)
- Read an item's Users beside it, and an email's User beside its Identity by @thomasjiangcy with @sentry-junior in [#5280](https://github.com/getsentry/junior/pull/5280)
- Close an Inbox item in one statement by @thomasjiangcy with @sentry-junior in [#5278](https://github.com/getsentry/junior/pull/5278)
- Cut serial SQL rounds when a person acts on an Inbox item by @thomasjiangcy with @sentry-junior in [#5272](https://github.com/getsentry/junior/pull/5272)

#### Other

- (agent-teams) Allow a child agent to find its parent by query by @dcramer with @sentry-junior in [#5292](https://github.com/getsentry/junior/pull/5292)
- (build) Take env from the juniorNitro and CLI entries by @thomasjiangcy with @sentry-junior in [#5271](https://github.com/getsentry/junior/pull/5271)
- (checks) Reject own-module mocks in fixtures, evals, and dashboard tests by @sentry-junior in [#5264](https://github.com/getsentry/junior/pull/5264)
- (config) Pass config values instead of stubbing env in unit and component tests by @thomasjiangcy with @sentry-junior in [#5270](https://github.com/getsentry/junior/pull/5270)
- (event-search) Index events above a seq watermark on the Conversation by @BYK with @sentry-junior in [#5208](https://github.com/getsentry/junior/pull/5208)
- (github) Name a close, not a merge, as the Quiet Event in the PR Watch comment by @sentry-junior in [#5273](https://github.com/getsentry/junior/pull/5273)
- (notifications) Serve the notification routes from operations by @sentry-junior in [#5323](https://github.com/getsentry/junior/pull/5323)
- (operations) Pass the viewer to input and output projections by @dcramer with @sentry-junior in [#5300](https://github.com/getsentry/junior/pull/5300)
- (parity) Count only a test's own Conversations when it finds a root by @thomasjiangcy with @sentry-junior in [#5263](https://github.com/getsentry/junior/pull/5263)
- (people) Serve the People routes from operations by @dcramer with @sentry-junior in [#5322](https://github.com/getsentry/junior/pull/5322)
- (pi) Drop the env API key fallback from Messages model streams by @thomasjiangcy with @sentry-junior in [#5269](https://github.com/getsentry/junior/pull/5269)
- (plugins) Read plugin manifest env vars from app config by @thomasjiangcy with @sentry-junior in [#5268](https://github.com/getsentry/junior/pull/5268)
- (spaces) Serve the Space routes from operations by @dcramer with @sentry-junior in [#5321](https://github.com/getsentry/junior/pull/5321)
- (workspaces) Serve the Workspace recipe routes from operations by @sentry-junior in [#5320](https://github.com/getsentry/junior/pull/5320)
- Skip blob downloads in full-history checkouts by @thomasjiangcy with @sentry-junior in [#5337](https://github.com/getsentry/junior/pull/5337)
- Stop eval fixture calls from looking like password sources to CodeQL by @dcramer with @sentry-junior in [#5362](https://github.com/getsentry/junior/pull/5362)

## 0.331.0

Junior expands spending and automation capabilities, modernizes conversation and search workflows, fixes operational issues, and tightens integration contracts requiring targeted client migrations.

### New Features ✨

Dashboard and spending improve; automation, Quick question, Inbox title, and fork APIs change, requiring scoped migrations for affected clients.

#### Dashboard

- Show every in-flight Conversation in the pane by @dcramer with @sentry-junior in [#5249](https://github.com/getsentry/junior/pull/5249)
- Record an Inbox list shown load span by @BYK with @sentry-junior in [#5224](https://github.com/getsentry/junior/pull/5224)
- Tidy up spend in the profile footer and menu by @MathurAditya724 with @sentry-junior in [#5215](https://github.com/getsentry/junior/pull/5215)
- Show the state icon of pull request and issue links in messages by @MathurAditya724 with @sentry-junior in [#5197](https://github.com/getsentry/junior/pull/5197)

#### Other

- (automations) Share Automation operations between the API and MCP by @dcramer with @sentry-junior in [#5235](https://github.com/getsentry/junior/pull/5235)
- (conversations) Store Quick questions as a Conversation kind by @thomasjiangcy with @sentry-junior in [#5200](https://github.com/getsentry/junior/pull/5200)
- (core) Add a step hook for host messages after each model reply by @sentry-junior in [#5212](https://github.com/getsentry/junior/pull/5212)
- (github) Show a pull request in the merge queue as queued by @thomasjiangcy with @sentry-junior in [#5211](https://github.com/getsentry/junior/pull/5211)
- (inbox) Stop reading and writing the Inbox item title by @BYK with @sentry-junior in [#5209](https://github.com/getsentry/junior/pull/5209)
- Remove user-facing Conversation forks by @dcramer with @sentry-junior in [#5193](https://github.com/getsentry/junior/pull/5193)

### Bug Fixes 🐛

Turns, Inbox, GitHub Watches, MCP validation, OAuth, evaluation, and loading behavior receive targeted correctness and usability fixes.

#### Core

- Give core Turns the sandbox's AGENTS.md, as main does by @thomasjiangcy with @sentry-junior in [#5205](https://github.com/getsentry/junior/pull/5205)
- Count action review rejections across a wake's steps by @thomasjiangcy with @sentry-junior in [#5225](https://github.com/getsentry/junior/pull/5225)
- Compact from a stale reply's measured input by @sentry-junior in [#5207](https://github.com/getsentry/junior/pull/5207)
- Steer a thread's `!!` reply into the running Turn by @thomasjiangcy with @sentry-junior in [#5179](https://github.com/getsentry/junior/pull/5179)
- Fail the Turn and keep a refused reply out of later prompts by @thomasjiangcy with @sentry-junior in [#5176](https://github.com/getsentry/junior/pull/5176)
- Give a tool call that the time limit cut off main's timed-out result by @thomasjiangcy with @sentry-junior in [#5157](https://github.com/getsentry/junior/pull/5157)
- End a child's stop when its parent sends it new work by @sentry-junior in [#5184](https://github.com/getsentry/junior/pull/5184)

#### Dashboard

- Keep tooltips from adding page scrollbars in Safari by @joshcirre with @sentry-junior in [#5256](https://github.com/getsentry/junior/pull/5256)
- Drop the tooltip on the In flight Unpin button by @MathurAditya724 with @sentry-junior in [#5210](https://github.com/getsentry/junior/pull/5210)
- Close a code change row when its card shows the change by @BYK with @sentry-junior in [#5195](https://github.com/getsentry/junior/pull/5195)
- Close Inbox item cards as their action starts by @BYK with @sentry-junior in [#5185](https://github.com/getsentry/junior/pull/5185)
- Size link state icons to the text and keep them on the label's line by @MathurAditya724 with @sentry-junior in [#5204](https://github.com/getsentry/junior/pull/5204)
- Fix minor UI issues by @BYK with @sentry-junior in [#5201](https://github.com/getsentry/junior/pull/5201)

#### GitHub

- Start a Turn when a Junior pull request merges by @dcramer with @sentry-junior in [#5245](https://github.com/getsentry/junior/pull/5245)
- Allow any update of Junior's own PR without a Guardian ask by @dcramer with @sentry-junior in [#5247](https://github.com/getsentry/junior/pull/5247)

#### Other

- (api) Describe every MCP tool input field and name invalid request fields by @dcramer with @sentry-junior in [#5250](https://github.com/getsentry/junior/pull/5250)
- (chat) Keep idle compaction off a Conversation with an open core Turn by @sentry-junior in [#5213](https://github.com/getsentry/junior/pull/5213)
- (evals) Delete Watches that point at an earlier test's Conversations by @thomasjiangcy with @sentry-junior in [#5124](https://github.com/getsentry/junior/pull/5124)
- (identities) Expire OAuth tokens that have no linked identity by @dcramer with @sentry-junior in [#5233](https://github.com/getsentry/junior/pull/5233)
- (inbox) Keep a linked row centered while the list fills in by @thomasjiangcy with @sentry-junior in [#5232](https://github.com/getsentry/junior/pull/5232)

### Documentation 📚

- (design) Drop the identifier gap from Automation parity by @dcramer with @sentry-junior in [#5246](https://github.com/getsentry/junior/pull/5246)
- (ios) Move the iOS rules from AGENTS.md into the iOS READMEs by @armcknight with @sentry-junior in [#5236](https://github.com/getsentry/junior/pull/5236)

### Internal Changes 🔧

Testing, dashboard, Inbox, queue, iOS, parity, and startup improve; core ToolExecutionHooks.afterCall now requires one AfterCallInput object, with no positional compatibility.

#### Cache Warming

- Wait for the warmup request before checking it by @MathurAditya724 with @sentry-junior in [#5222](https://github.com/getsentry/junior/pull/5222)
- Send real warmups in the tool wait tests by @thomasjiangcy with @sentry-junior in [#5099](https://github.com/getsentry/junior/pull/5099)

#### Dashboard

- Hover metric tooltips and open drawers for real by @thomasjiangcy with @sentry-junior in [#5239](https://github.com/getsentry/junior/pull/5239)
- Stream the first Conversation detail with the page by @BYK with @sentry-junior in [#5238](https://github.com/getsentry/junior/pull/5238)
- Start the Inbox list read from the page head by @BYK with @sentry-junior in [#5228](https://github.com/getsentry/junior/pull/5228)
- Fake the versions poll clock and import the app before each test by @thomasjiangcy with @sentry-junior in [#5094](https://github.com/getsentry/junior/pull/5094)
- Read fewer pages in the detail state and the waiting check by @BYK with @sentry-junior in [#5182](https://github.com/getsentry/junior/pull/5182)

#### Inbox

- Read less and wait less when a person acts on an Inbox item by @BYK with @sentry-junior in [#5214](https://github.com/getsentry/junior/pull/5214)
- Read related items' headlines by id, not in the ranked reads by @BYK with @sentry-junior in [#5199](https://github.com/getsentry/junior/pull/5199)

#### Integration

- Cut idle waits that prove nothing by @thomasjiangcy with @sentry-junior in [#5111](https://github.com/getsentry/junior/pull/5111)
- Order integration test files by their last durations by @thomasjiangcy with @sentry-junior in [#5110](https://github.com/getsentry/junior/pull/5110)

#### iOS

- Generate the module build matrix from the project.yml target graph with yq by @armcknight with @sentry-junior in [#5148](https://github.com/getsentry/junior/pull/5148)
- Run the UI tests with animations off by default by @armcknight with @sentry-junior in [#5248](https://github.com/getsentry/junior/pull/5248)
- Name the launch environment variables and flags in enums, list them in the schemes, and add a debug menu by @armcknight with @sentry-junior in [#5147](https://github.com/getsentry/junior/pull/5147)
- Build each module in parallel and skip targets whose sources built before by @armcknight with @sentry-junior in [#5146](https://github.com/getsentry/junior/pull/5146)
- Split the app into static library modules for state, components, and each area by @armcknight with @sentry-junior in [#5145](https://github.com/getsentry/junior/pull/5145)
- Put each type in its own file by @armcknight with @sentry-junior in [#5143](https://github.com/getsentry/junior/pull/5143)
- Run screenshots only on manual dispatch by @armcknight with @sentry-junior in [#5234](https://github.com/getsentry/junior/pull/5234)
- Drop the loopback note from the OAuth sign-in doc comment by @sentry-junior in [#4215](https://github.com/getsentry/junior/pull/4215)
- Move the build settings out of project.yml into xcconfig files by @armcknight with @sentry-junior in [#5141](https://github.com/getsentry/junior/pull/5141)
- Keep the app's Info.plist in a file instead of project.yml by @armcknight with @sentry-junior in [#5140](https://github.com/getsentry/junior/pull/5140)

#### Parity

- Prove a person's Thread Turn reports to the parent as no person by @thomasjiangcy with @sentry-junior in [#5221](https://github.com/getsentry/junior/pull/5221)
- Cover Lead and two-Actor agent-teams rows on both engines by @sentry-junior in [#5194](https://github.com/getsentry/junior/pull/5194)
- Prove child agent To-do, Watch and Inbox tool rows on both engines by @sentry-junior in [#5168](https://github.com/getsentry/junior/pull/5168)
- Prove child agent result rows on both engines by @sentry-junior in [#5163](https://github.com/getsentry/junior/pull/5163)

#### Queue

- Pass the queue API URL as a config option in the consumer test by @thomasjiangcy with @sentry-junior in [#5218](https://github.com/getsentry/junior/pull/5218)
- Run the Vercel queue tests on the local queue server by @thomasjiangcy with @sentry-junior in [#5112](https://github.com/getsentry/junior/pull/5112)

#### Other

- (agent) Fail agent startup with a retired Automation skill by @thomasjiangcy with @sentry-junior in [#5100](https://github.com/getsentry/junior/pull/5100)
- (ai) Serve AI Gateway answers over HTTP instead of mocking the AI SDK by @thomasjiangcy with @sentry-junior in [#5115](https://github.com/getsentry/junior/pull/5115)
- (config) Read the AI Gateway API key into app config by @thomasjiangcy with @sentry-junior in [#5216](https://github.com/getsentry/junior/pull/5216)
- (conversations) Read the feed's Needs you rows from stored statuses by @dcramer with @sentry-junior in [#5188](https://github.com/getsentry/junior/pull/5188)
- (core) Pass afterCall one input object by @sentry-junior in [#5203](https://github.com/getsentry/junior/pull/5203)
- (egress) Pass the egress base URL and secret as config options by @thomasjiangcy with @sentry-junior in [#5219](https://github.com/getsentry/junior/pull/5219)
- (engine) End a dead worker's run before the queue server closes by @thomasjiangcy with @sentry-junior in [#5206](https://github.com/getsentry/junior/pull/5206)
- (evals) Remove the module mocks from junior-evals by @thomasjiangcy with @sentry-junior in [#5243](https://github.com/getsentry/junior/pull/5243)
- (fixtures) Pass the test build to createApp instead of mocking virtual modules by @thomasjiangcy with @sentry-junior in [#5237](https://github.com/getsentry/junior/pull/5237)
- (lint) Drop stale lint exemptions and messages after the mock removals by @sentry-junior in [#5137](https://github.com/getsentry/junior/pull/5137)
- (mcp) Run the MCP client tests against a real MCP server by @thomasjiangcy with @sentry-junior in [#5217](https://github.com/getsentry/junior/pull/5217)
- (neon) Give the overflow pool its pg client class by @thomasjiangcy with @sentry-junior in [#5116](https://github.com/getsentry/junior/pull/5116)
- (plugins) Run the real Pi agent in the plugin hook tests by @thomasjiangcy with @sentry-junior in [#5103](https://github.com/getsentry/junior/pull/5103)
- (postgres) Truncate only the tables that a test changed by @thomasjiangcy with @sentry-junior in [#5109](https://github.com/getsentry/junior/pull/5109)
- (sandbox) Inject the Vercel Sandbox SDK instead of mocking it by @thomasjiangcy with @sentry-junior in [#5113](https://github.com/getsentry/junior/pull/5113)
- (slack) Build the real Slack adapter in the adapter test by @thomasjiangcy with @sentry-junior in [#5114](https://github.com/getsentry/junior/pull/5114)
- (web-fetch) Take the hostname lookup as an input by @thomasjiangcy with @sentry-junior in [#5104](https://github.com/getsentry/junior/pull/5104)
- Run the unit and component suites without isolation by @thomasjiangcy with @sentry-junior in [#5230](https://github.com/getsentry/junior/pull/5230)
- Run the real OIDC libraries in the token tests by @thomasjiangcy with @sentry-junior in [#5105](https://github.com/getsentry/junior/pull/5105)
- Run SQL storage tests on the file's test database by @thomasjiangcy with @sentry-junior in [#5098](https://github.com/getsentry/junior/pull/5098)
- Stop unit and component tests from replacing process.env by @thomasjiangcy with @sentry-junior in [#5096](https://github.com/getsentry/junior/pull/5096)
- Run dashboard e2e in three shards by @thomasjiangcy with @sentry-junior in [#5095](https://github.com/getsentry/junior/pull/5095)
- Report junior coverage in its own job, off the required path by @thomasjiangcy with @sentry-junior in [#5093](https://github.com/getsentry/junior/pull/5093)
- Skip blobs in the changes checkout and poll s3 health every second by @thomasjiangcy with @sentry-junior in [#5091](https://github.com/getsentry/junior/pull/5091)

## 0.330.0

Users can manage active conversations more easily, while grouped inputs, faster updates, and narrower inbox queries make daily work more responsive.

### New Features ✨

- (dashboard) Unpin from the pin of an In flight row by @MathurAditya724 with @sentry-junior in [#5191](https://github.com/getsentry/junior/pull/5191)

### Bug Fixes 🐛

- (core) Run an input as its own Turn when a Turn waits before its request by @thomasjiangcy with @sentry-junior in [#5174](https://github.com/getsentry/junior/pull/5174)
- (github) Drop attribution and mention rules from the GitHub skills by @dcramer with @sentry-junior in [#5180](https://github.com/getsentry/junior/pull/5180)
- (identities) Skip the User upsert when it changes nothing by @sentry-junior in [#5186](https://github.com/getsentry/junior/pull/5186)

### Internal Changes 🔧

- (inbox) Read each item's head from its own row by @BYK with @sentry-junior in [#5187](https://github.com/getsentry/junior/pull/5187)

## 0.329.0

Users get more dependable collaboration and automation, while broader tests clarify behavior and preserve compatibility across core workflows.

### New Features ✨

Core improves Slack conversation handling, spend visibility, collaborative drawing, authorization pauses, and safer tool-action evaluation.

#### Core

- Decide Slack thread messages with no mention after the ack by @thomasjiangcy with @sentry-junior in [#5156](https://github.com/getsentry/junior/pull/5156)
- Wait before the model request for a restored MCP provider's sign-in by @thomasjiangcy with @sentry-junior in [#5119](https://github.com/getsentry/junior/pull/5119)
- Show reportProgress status on core Turns by @sentry-junior in [#5132](https://github.com/getsentry/junior/pull/5132)
- End a wake's steps at the host's time limit by @thomasjiangcy with @sentry-junior in [#5106](https://github.com/getsentry/junior/pull/5106)

#### Other

- (dashboard) Break out overhead spend by Automations, Events, and other by @BYK with @sentry-junior in [#5175](https://github.com/getsentry/junior/pull/5175)
- (excalidraw) Add Excalidraw+ MCP plugin package by @dcramer with @sentry-junior in [#5144](https://github.com/getsentry/junior/pull/5144)
- (guardian) Align the agent Guardian with Claude Code auto mode by @dcramer with @sentry-junior in [#5040](https://github.com/getsentry/junior/pull/5040)

### Bug Fixes 🐛

Core preserves conversation context, scopes privacy, recovers retries, and reduces stale states across Slack, mobile, automation, and evaluation.

#### Core

- Keep a web message's API id in the transcript, and mark web replies' Source by @sentry-junior in [#5173](https://github.com/getsentry/junior/pull/5173)
- Give a child agent no Slack facts in its runtime context, as main does by @sentry-junior in [#5166](https://github.com/getsentry/junior/pull/5166)
- Tell a child's parent when its worker died on every try, in main's words by @sentry-junior in [#5164](https://github.com/getsentry/junior/pull/5164)
- Keep a preempted result when a call's review cannot run by @thomasjiangcy with @sentry-junior in [#5135](https://github.com/getsentry/junior/pull/5135)
- Answer an explicit default-repo request with no Turn by @thomasjiangcy with @sentry-junior in [#5133](https://github.com/getsentry/junior/pull/5133)
- Count the automated-Turn limit in the commit that ends the Turn by @thomasjiangcy with @sentry-junior in [#5134](https://github.com/getsentry/junior/pull/5134)
- Deliver a child's cards with the parent reply its result starts by @sentry-junior in [#5158](https://github.com/getsentry/junior/pull/5158)
- Record a tool call's start on core Turns by @sentry-junior in [#5154](https://github.com/getsentry/junior/pull/5154)
- Remove the processing reaction while a core Turn waits for a sign-in by @thomasjiangcy with @sentry-junior in [#5160](https://github.com/getsentry/junior/pull/5160)
- Match main's thread context cursor and reply thinking level by @sentry-junior in [#5153](https://github.com/getsentry/junior/pull/5153)
- Show the configuration in a core Turn's context by @sentry-junior in [#5125](https://github.com/getsentry/junior/pull/5125)
- Post main's content-policy note for a refused model request by @thomasjiangcy with @sentry-junior in [#5131](https://github.com/getsentry/junior/pull/5131)
- Save main's meta on a person's visible message by @thomasjiangcy with @sentry-junior in [#5126](https://github.com/getsentry/junior/pull/5126)
- Fork a Conversation at a core Turn's reply by @sentry-junior in [#5122](https://github.com/getsentry/junior/pull/5122)
- Load the skill that a skill-mode Automation names by @sentry-junior in [#5121](https://github.com/getsentry/junior/pull/5121)
- Report and apply a child agent's stop on core by @thomasjiangcy with @sentry-junior in [#5120](https://github.com/getsentry/junior/pull/5120)
- Give the MCP sign-in wait only to the call that needs it by @sentry-junior in [#5107](https://github.com/getsentry/junior/pull/5107)

#### Telemetry

- Record decision content on gen_ai.decide spans by @vgrozdanic and @dcramer with @sentry-junior in [#4482](https://github.com/getsentry/junior/pull/4482)
- Derive model call privacy from the named Conversation by @dcramer and @jamieQ with @sentry-junior in [#5155](https://github.com/getsentry/junior/pull/5155)

#### Other

- (dashboard) Center the new conversation composer on phones by @MathurAditya724 with @sentry-junior in [#5138](https://github.com/getsentry/junior/pull/5138)
- (dispatch) Start a dispatch Turn again when its worker died before the first checkpoint by @thomasjiangcy with @sentry-junior in [#5117](https://github.com/getsentry/junior/pull/5117)
- (evals) Report model usage from spans and count wrong results as failures by @dcramer with @sentry-junior in [#5161](https://github.com/getsentry/junior/pull/5161)
- (github) Allow before → after timings in pull request descriptions by @joshuarli with @sentry-junior in [#5152](https://github.com/getsentry/junior/pull/5152)
- (inbox) Skip the closed note on a click on a closed Slack card by @dcramer with @sentry-junior in [#5136](https://github.com/getsentry/junior/pull/5136)
- (ios) Hide the navigation bar outside the Conversation inspector by @armcknight with @sentry-junior and @claude in [#4805](https://github.com/getsentry/junior/pull/4805)
- (oauth) Expire the web sign-in prompt with its link by @szokeasaurusrex with @sentry-junior in [#4915](https://github.com/getsentry/junior/pull/4915)
- (slack) Complete the processing reaction when a core Turn waits before its request by @sentry-junior in [#5172](https://github.com/getsentry/junior/pull/5172)

### Internal Changes 🔧

Testing now covers more engine behavior, skill workflows, time advancement, and documented parity differences.

#### Evals

- Lease fixed Cloudflare Tunnel slots for eval jobs by @thomasjiangcy with @sentry-junior in [#5167](https://github.com/getsentry/junior/pull/5167)
- Run the agent evals on the core Turn engine next to main by @thomasjiangcy with @sentry-junior in [#5090](https://github.com/getsentry/junior/pull/5090)
- Send the later stop-case mention 1 ms after the stop by @thomasjiangcy with @sentry-junior in [#5128](https://github.com/getsentry/junior/pull/5128)

#### Fixtures

- Install skills and run skill-mode Automations in the engine fixture by @thomasjiangcy with @sentry-junior in [#5123](https://github.com/getsentry/junior/pull/5123)
- Move core's Turn times with advanceTime in the engine fixture by @thomasjiangcy with @sentry-junior in [#5129](https://github.com/getsentry/junior/pull/5129)

#### Parity

- Prove the web message id in the transcript on core by @sentry-junior in [#5183](https://github.com/getsentry/junior/pull/5183)
- Prove the Slack steering override and defer delivery rows by @sentry-junior in [#5169](https://github.com/getsentry/junior/pull/5169)
- Prove dashboard intake rows on both engines by @sentry-junior in [#5171](https://github.com/getsentry/junior/pull/5171)
- Prove Slack intake and delivery failure rows on both engines by @thomasjiangcy with @sentry-junior in [#5170](https://github.com/getsentry/junior/pull/5170)
- Prove child agent stop and Thread rows on both engines by @sentry-junior in [#5165](https://github.com/getsentry/junior/pull/5165)
- Prove child agent spawn rows on both engines by @sentry-junior in [#5162](https://github.com/getsentry/junior/pull/5162)
- Cover the Slack thread context of a Turn on both engines by @sentry-junior in [#5159](https://github.com/getsentry/junior/pull/5159)
- Record join-and-wake for a new message during a sign-in wait by @thomasjiangcy with @sentry-junior in [#5151](https://github.com/getsentry/junior/pull/5151)
- Stop the child after its parent's To-do exists by @sentry-junior in [#5150](https://github.com/getsentry/junior/pull/5150)
- Skip main's run of the helper-ends-first race by @thomasjiangcy with @sentry-junior in [#5130](https://github.com/getsentry/junior/pull/5130)
- Prove a Slack stop's cutoff in the same millisecond by @thomasjiangcy with @sentry-junior in [#5127](https://github.com/getsentry/junior/pull/5127)
- Prove Watch Event intake and the Slack 503 retry on both engines by @sentry-junior in [#5089](https://github.com/getsentry/junior/pull/5089)

## 0.328.0

Apps gain explicit multi-context operation, richer workflows, clearer automation, stronger execution boundaries, broader controls, and documentation, while upgrades require API and host setup changes.

### Breaking Changes 🛠

- (app) Read every app service from the app context by @thomasjiangcy with @sentry-junior in [#4793](https://github.com/getsentry/junior/pull/4793)

### New Features ✨

Apps gain richer conversations, configurable runtimes, clearer collaborative workflows, event exclusions, TestFlight telemetry, and expanded workspace controls.

#### App

- Accept the Turn engine in createApp by @thomasjiangcy with @sentry-junior in [#5051](https://github.com/getsentry/junior/pull/5051)
- Accept content paths in createApp by @thomasjiangcy with @sentry-junior in [#5005](https://github.com/getsentry/junior/pull/5005)
- Pass the juniorNitro() build into createApp by @thomasjiangcy with @sentry-junior in [#5002](https://github.com/getsentry/junior/pull/5002)
- Accept the queue API URL in createApp by @thomasjiangcy with @sentry-junior in [#5013](https://github.com/getsentry/junior/pull/5013)

#### Core

- Show the Slack status while a core Turn works by @sentry-junior in [#5097](https://github.com/getsentry/junior/pull/5097)
- Ask for MCP sign-in on core Turns by @thomasjiangcy with @sentry-junior in [#5101](https://github.com/getsentry/junior/pull/5101)
- Start a fork child with its parent's history on core by @sentry-junior in [#5087](https://github.com/getsentry/junior/pull/5087)
- End a stopped child's subagent markers on core by @sentry-junior in [#5085](https://github.com/getsentry/junior/pull/5085)
- Name unreported siblings and end subagent markers in core results by @sentry-junior in [#5082](https://github.com/getsentry/junior/pull/5082)
- Title a Conversation after a core Turn by @sentry-junior in [#5083](https://github.com/getsentry/junior/pull/5083)
- Record a child's agent update in the commit that ends its Turn by @sentry-junior in [#5077](https://github.com/getsentry/junior/pull/5077)
- Run session tasks and metadata after a core Turn by @thomasjiangcy with @sentry-junior in [#5078](https://github.com/getsentry/junior/pull/5078)
- Write agent messages to the target's core inbox from the sending Turn by @sentry-junior in [#5076](https://github.com/getsentry/junior/pull/5076)
- List stopAgent and archiveAgent on core Turns by @thomasjiangcy with @sentry-junior in [#5043](https://github.com/getsentry/junior/pull/5043)
- Send a child agent's result to its parent through the outbox by @thomasjiangcy with @sentry-junior in [#5042](https://github.com/getsentry/junior/pull/5042)
- Keep held Events as Conversation notes by @sentry-junior in [#5035](https://github.com/getsentry/junior/pull/5035)
- Give core Turns main's MCP tools without sign-in by @thomasjiangcy with @sentry-junior in [#5023](https://github.com/getsentry/junior/pull/5023)
- Send messageAgent messages from core Turns by @sentry-junior in [#5021](https://github.com/getsentry/junior/pull/5021)
- Hold core Turns at the automated-Turn limit by @sentry-junior in [#5015](https://github.com/getsentry/junior/pull/5015)
- Give core Turns the files of their inputs by @sentry-junior in [#5020](https://github.com/getsentry/junior/pull/5020)
- Give core Turns main's file tools and image input by @sentry-junior in [#5017](https://github.com/getsentry/junior/pull/5017)
- Start child agents from core Turns by @thomasjiangcy with @sentry-junior in [#4997](https://github.com/getsentry/junior/pull/4997)
- Clear the Slack receipts of core input that a stop drops by @sentry-junior in [#4992](https://github.com/getsentry/junior/pull/4992)
- Request background summaries from core Turns by @sentry-junior in [#4986](https://github.com/getsentry/junior/pull/4986)
- Settle a core Turn's Slack receipt when the Turn ends by @thomasjiangcy with @sentry-junior in [#4970](https://github.com/getsentry/junior/pull/4970)
- Give core Turns main's Code Mode by @sentry-junior in [#4969](https://github.com/getsentry/junior/pull/4969)
- Compact core Turns with main's compaction by @thomasjiangcy with @sentry-junior in [#4959](https://github.com/getsentry/junior/pull/4959)
- Give core Turns main's tool registry by @sentry-junior in [#4956](https://github.com/getsentry/junior/pull/4956)
- Settle an Automation run's dispatch in its own Turn-ended consumer by @thomasjiangcy with @sentry-junior in [#4953](https://github.com/getsentry/junior/pull/4953)
- Give core's Turn context main's Slack channel facts by @sentry-junior in [#4947](https://github.com/getsentry/junior/pull/4947)
- Retry each reply Destination on its own stream by @thomasjiangcy with @sentry-junior in [#4932](https://github.com/getsentry/junior/pull/4932)
- Post an Automation run's reply to each of its outcomes by @thomasjiangcy with @sentry-junior in [#4908](https://github.com/getsentry/junior/pull/4908)
- Add a compaction step to core Turns by @thomasjiangcy with @sentry-junior in [#4897](https://github.com/getsentry/junior/pull/4897)
- Add an exact Destination key to Turn inputs and outbox rows by @thomasjiangcy with @sentry-junior in [#4896](https://github.com/getsentry/junior/pull/4896)
- Give core Turns main's system prompt for their Prompt mode by @thomasjiangcy with @sentry-junior in [#4892](https://github.com/getsentry/junior/pull/4892)
- Report step facts and wake outcomes for telemetry by @thomasjiangcy with @sentry-junior in [#4890](https://github.com/getsentry/junior/pull/4890)
- Give core Turns main's answer tools and answer reminder by @thomasjiangcy with @sentry-junior in [#4886](https://github.com/getsentry/junior/pull/4886)
- Store when ingress received each core input by @sentry-junior in [#4872](https://github.com/getsentry/junior/pull/4872)
- Give core's agent Guardian the Watch of an Event Turn by @thomasjiangcy with @sentry-junior in [#4880](https://github.com/getsentry/junior/pull/4880)
- Record Guardian's decision and rule on core tool-call spans by @thomasjiangcy with @sentry-junior in [#4878](https://github.com/getsentry/junior/pull/4878)
- Give core Turns main's agent trace and per-Turn spans by @thomasjiangcy with @sentry-junior in [#4875](https://github.com/getsentry/junior/pull/4875)
- Give core's Guardian review main's agent Guardian facts by @sentry-junior in [#4873](https://github.com/getsentry/junior/pull/4873)
- Run sequential tool calls one at a time, each reviewed right before it runs by @sentry-junior in [#4866](https://github.com/getsentry/junior/pull/4866)

#### Dashboard

- Cap each Conversation details section at 3 rows by @thomasjiangcy with @sentry-junior in [#4954](https://github.com/getsentry/junior/pull/4954)
- Collapse To-dos below linked work and drop their status menu by @dcramer with @sentry-junior in [#4931](https://github.com/getsentry/junior/pull/4931)
- Open Usage from the cost in Conversation details by @dcramer with @sentry-junior in [#4926](https://github.com/getsentry/junior/pull/4926)
- Read transcript question cards from the Conversation's questions by @BYK with @sentry-junior in [#4846](https://github.com/getsentry/junior/pull/4846)

#### Inbox

- Name plugin items from their subject, and drop the plugin item title by @BYK with @sentry-junior in [#5031](https://github.com/getsentry/junior/pull/5031)
- Name To-do, Automation alert, and reply items from their subject by @BYK with @sentry-junior in [#5029](https://github.com/getsentry/junior/pull/5029)
- Read each plugin item's ask from one view on every surface by @BYK with @sentry-junior in [#5024](https://github.com/getsentry/junior/pull/5024)
- Read the ask from the subject's plugin table by @BYK with @sentry-junior in [#4928](https://github.com/getsentry/junior/pull/4928)

#### Other

- (automations) Skip events with exclude filters by @dcramer with @sentry-junior in [#4898](https://github.com/getsentry/junior/pull/4898)
- (ios) Report crashes, errors, traces, and replays to Sentry by @armcknight with @sentry-junior in [#4955](https://github.com/getsentry/junior/pull/4955)
- (linear) Let the service account save issues and comments by @dcramer with @sentry-junior in [#4920](https://github.com/getsentry/junior/pull/4920)
- (spaces) Edit a Space and show its instructions from its Lead by @dcramer with @sentry-junior in [#4929](https://github.com/getsentry/junior/pull/4929)
- Attribute Linear and GitHub writes to their Work owner by @dcramer with @sentry-junior in [#4923](https://github.com/getsentry/junior/pull/4923)

### Bug Fixes 🐛

Conversation handling, execution flows, evaluations, GitHub interactions, storage, integrations, and plugin validation now behave more predictably.

#### Conversations

- Let the heartbeat settle Conversations stuck at working by @dcramer with @sentry-junior in [#4895](https://github.com/getsentry/junior/pull/4895)
- Hold only the Conversation at the automated-turn limit by @dcramer with @sentry-junior in [#4803](https://github.com/getsentry/junior/pull/4803)
- Give every Conversation its root's Destination by @BYK with @sentry-junior in [#4905](https://github.com/getsentry/junior/pull/4905)

#### Core

- Skip the later calls of a sequential batch after a sign-in wait by @sentry-junior in [#5108](https://github.com/getsentry/junior/pull/5108)
- Deliver agent updates to Watches when a core Turn ends by @sentry-junior in [#5102](https://github.com/getsentry/junior/pull/5102)
- Save a model request's prompt to history before the model call by @sentry-junior in [#5080](https://github.com/getsentry/junior/pull/5080)
- Keep a gated Turn's text stops out of its history by @thomasjiangcy with @sentry-junior in [#5074](https://github.com/getsentry/junior/pull/5074)
- Count a waiting child update in childAgentStillWorks by @sentry-junior in [#5075](https://github.com/getsentry/junior/pull/5075)
- Post tool-result cards with core Slack replies by @sentry-junior in [#5070](https://github.com/getsentry/junior/pull/5070)
- Load the Slack Location's configuration for core tool calls by @sentry-junior in [#5062](https://github.com/getsentry/junior/pull/5062)
- Give invalid tool arguments main's error on core Turns by @sentry-junior in [#5025](https://github.com/getsentry/junior/pull/5025)
- Post main's thread notice when a Turn waits for sign-in by @thomasjiangcy with @sentry-junior in [#5010](https://github.com/getsentry/junior/pull/5010)
- Complete the Slack receipt of a Turn whose model run failed by @thomasjiangcy with @sentry-junior in [#5004](https://github.com/getsentry/junior/pull/5004)
- Count a core Turn's script calls as main charges them by @sentry-junior in [#4982](https://github.com/getsentry/junior/pull/4982)
- Send each Turn-ended message until it's recorded as sent by @thomasjiangcy with @sentry-junior in [#4942](https://github.com/getsentry/junior/pull/4942)
- End a superseded Turn during a compaction step by @thomasjiangcy with @sentry-junior in [#4909](https://github.com/getsentry/junior/pull/4909)
- Run no call of a message that mixes an answer tool with other calls by @thomasjiangcy with @sentry-junior in [#4891](https://github.com/getsentry/junior/pull/4891)
- Post an Automation run's reply and store reportBlocked by @thomasjiangcy with @sentry-junior in [#4894](https://github.com/getsentry/junior/pull/4894)
- Don't post an Automation run's final text by @thomasjiangcy with @sentry-junior in [#4882](https://github.com/getsentry/junior/pull/4882)
- Post main's failure notice when a core Turn fails by @thomasjiangcy with @sentry-junior in [#4887](https://github.com/getsentry/junior/pull/4887)
- Post a Watch Event's reply to the Conversation's Location by @sentry-junior in [#4871](https://github.com/getsentry/junior/pull/4871)
- Show thread image summaries in a core Turn's thread context by @thomasjiangcy with @sentry-junior in [#4874](https://github.com/getsentry/junior/pull/4874)
- Save a Slack Turn's Location, profile and mention-free text by @thomasjiangcy with @sentry-junior in [#4863](https://github.com/getsentry/junior/pull/4863)

#### Evals

- Fix the eval idle-wait regression from #5026 by @sentry-junior in [#5053](https://github.com/getsentry/junior/pull/5053)
- Assert event automation credential effects only with tool calls by @dcramer with @sentry-junior in [#4927](https://github.com/getsentry/junior/pull/4927)

#### GitHub

- Drop the @ from GitHub account card labels by @BYK with @sentry-junior in [#5028](https://github.com/getsentry/junior/pull/5028)
- Show the PR ask that the next action decides by @BYK with @sentry-junior in [#4903](https://github.com/getsentry/junior/pull/4903)

#### Other

- (attachments) Share one attachment storage per app by @thomasjiangcy with @sentry-junior in [#5027](https://github.com/getsentry/junior/pull/5027)
- (automations) Bind only outcome threads at the run's Destination by @joshuarli with @sentry-junior in [#5049](https://github.com/getsentry/junior/pull/5049)
- (dashboard) Hide the questions pill once its card shows in full by @thomasjiangcy with @sentry-junior in [#5001](https://github.com/getsentry/junior/pull/5001)
- (db) Validate the turn outbox state check by @thomasjiangcy with @sentry-junior in [#4879](https://github.com/getsentry/junior/pull/4879)
- (events) Strip unknown fields when reading stored Watches by @thomasjiangcy with @sentry-junior in [#4889](https://github.com/getsentry/junior/pull/4889)
- (ios) Let the software Return key add a line instead of sending by @rahulchhabria with @sentry-junior in [#4939](https://github.com/getsentry/junior/pull/4939)
- (mcp) Return guard failures from MCP OAuth finalize as is by @thomasjiangcy with @sentry-junior in [#5011](https://github.com/getsentry/junior/pull/5011)
- (plugins) Reject sandbox env vars that two plugins declare by @MathurAditya724 with @sentry-junior in [#4767](https://github.com/getsentry/junior/pull/4767)
- (queue) Close each local Vercel Queues connection after its response by @thomasjiangcy with @sentry-junior in [#5006](https://github.com/getsentry/junior/pull/5006)
- (task-execution) Don't retry a Turn on an invalid stored Watch by @thomasjiangcy with @sentry-junior in [#4893](https://github.com/getsentry/junior/pull/4893)
- (test) Fix main's red integration check in agent-teams message-to-parent by @sentry-junior in [#5041](https://github.com/getsentry/junior/pull/5041)
- (workspaces) Say that switchWorkspace must be called alone by @joshuarli with @sentry-junior in [#4945](https://github.com/getsentry/junior/pull/4945)

### Documentation 📚

- (design) State the intent of the mobile app by @armcknight with @claude and @sentry-junior in [#5047](https://github.com/getsentry/junior/pull/5047)
- Add the Guardian page under Security & Authority by @dcramer with @sentry-junior in [#4860](https://github.com/getsentry/junior/pull/4860)

### Internal Changes 🔧

Junior improves cache warming, CLI contracts, core host boundaries, access checks, startup setup, testing, and sandbox context construction.

#### Cache Warming

- Cut the warmup margin from 45s to 20s by @BYK with @sentry-junior in [#5016](https://github.com/getsentry/junior/pull/5016)
- Remove the savings re-fill from history by @BYK with @sentry-junior in [#4934](https://github.com/getsentry/junior/pull/4934)

#### CLI

- Wait for the interactive chat prompt itself, not 1s by @sentry-junior in [#5044](https://github.com/getsentry/junior/pull/5044)
- Require the plugin set when loading plugin commands by @thomasjiangcy with @sentry-junior in [#4980](https://github.com/getsentry/junior/pull/4980)

#### Compaction

- Leave a Turn's pending messages out of the compaction plan by @thomasjiangcy with @sentry-junior in [#4946](https://github.com/getsentry/junior/pull/4946)
- Split main's compaction into a plan and a write by @thomasjiangcy with @sentry-junior in [#4930](https://github.com/getsentry/junior/pull/4930)

#### Core

- Make the stop and placement rules state every choice by @thomasjiangcy with @sentry-junior in [#5079](https://github.com/getsentry/junior/pull/5079)
- Drop the unused carry and untimed hold from placement by @thomasjiangcy with @sentry-junior in [#5052](https://github.com/getsentry/junior/pull/5052)
- Prove main's image and file tools on both engines by @sentry-junior in [#5039](https://github.com/getsentry/junior/pull/5039)
- Take tracing from EngineContext by @sentry-junior in [#5018](https://github.com/getsentry/junior/pull/5018)
- Prove the other four Code Mode rows on both engines by @thomasjiangcy with @sentry-junior in [#4995](https://github.com/getsentry/junior/pull/4995)
- Prove two Code Mode rows on both engines by @sentry-junior in [#4988](https://github.com/getsentry/junior/pull/4988)
- Answer the agent Guardian from the AI emulator by @sentry-junior in [#4987](https://github.com/getsentry/junior/pull/4987)
- Store compaction details as opaque data by @sentry-junior in [#4983](https://github.com/getsentry/junior/pull/4983)
- Move extractGenAiUsageSummary out of main's logger by @sentry-junior in [#4973](https://github.com/getsentry/junior/pull/4973)
- Take core's logger from the host and move state out of EngineContext by @thomasjiangcy with @sentry-junior in [#4961](https://github.com/getsentry/junior/pull/4961)
- Move AI Gateway specifics out of the model client by @thomasjiangcy with @sentry-junior in [#4948](https://github.com/getsentry/junior/pull/4948)
- Give core its own message provenance by @thomasjiangcy with @sentry-junior in [#4951](https://github.com/getsentry/junior/pull/4951)
- Send a run's answer rows once when both Turn-end consumers run by @thomasjiangcy with @sentry-junior in [#4964](https://github.com/getsentry/junior/pull/4964)
- Replace compat__inputsRead with a neutral hook by @thomasjiangcy with @sentry-junior in [#4949](https://github.com/getsentry/junior/pull/4949)
- Give core its own Turn failure codes by @thomasjiangcy with @sentry-junior in [#4952](https://github.com/getsentry/junior/pull/4952)
- Store an opaque Source on Turn inputs by @sentry-junior in [#4944](https://github.com/getsentry/junior/pull/4944)
- Bump detail_version from the host after each step by @thomasjiangcy with @sentry-junior in [#4937](https://github.com/getsentry/junior/pull/4937)
- Purge Turn rows through core by @thomasjiangcy with @sentry-junior in [#4938](https://github.com/getsentry/junior/pull/4938)
- End Turns through one writer by @thomasjiangcy with @sentry-junior in [#4935](https://github.com/getsentry/junior/pull/4935)
- Tighten the core import boundary checks by @thomasjiangcy with @sentry-junior in [#4936](https://github.com/getsentry/junior/pull/4936)

#### Dashboard

- Press the Automations row only once it marks the page by @sentry-junior in [#5046](https://github.com/getsentry/junior/pull/5046)
- Split Automations list paging from the in-place row expand by @thomasjiangcy with @sentry-junior in [#5045](https://github.com/getsentry/junior/pull/5045)
- Run e2e with 4 workers and balance shards by @thomasjiangcy with @sentry-junior in [#4958](https://github.com/getsentry/junior/pull/4958)
- Load the earlier page before the Google link hover by @BYK with @sentry-junior in [#4906](https://github.com/getsentry/junior/pull/4906)

#### Evals

- Stop uploading integration tests to Sentry Evals by @dcramer with @sentry-junior in [#4976](https://github.com/getsentry/junior/pull/4976)
- Report eval misses below a baseline as neutral by @dcramer with @sentry-junior in [#4925](https://github.com/getsentry/junior/pull/4925)
- Remove the nested child agent eval case by @dcramer with @sentry-junior in [#4916](https://github.com/getsentry/junior/pull/4916)
- Add Guardian design cases for routine Space work that asked by @thomasjiangcy with @sentry-junior in [#4888](https://github.com/getsentry/junior/pull/4888)
- Bump @sentry/roach to 0.4.0 by @dcramer with @sentry-junior in [#4883](https://github.com/getsentry/junior/pull/4883)

#### Inbox

- Read item and Conversation access from each row's own columns by @BYK with @sentry-junior in [#4922](https://github.com/getsentry/junior/pull/4922)
- Find a User's assigned items from indexes before the To-do check by @BYK with @sentry-junior in [#4899](https://github.com/getsentry/junior/pull/4899)
- Index the close order of closed Inbox items by @BYK with @sentry-junior in [#4901](https://github.com/getsentry/junior/pull/4901)

#### Logging

- Read real log records and Sentry spans instead of mocks by @thomasjiangcy with @sentry-junior in [#4981](https://github.com/getsentry/junior/pull/4981)
- Configure logging once at the process edge by @thomasjiangcy with @sentry-junior in [#4977](https://github.com/getsentry/junior/pull/4977)

#### MCP

- Serve a real MCP server through MSW instead of mocking the client by @thomasjiangcy with @sentry-junior in [#4998](https://github.com/getsentry/junior/pull/4998)
- Assert the 400 and deleted session for a replaced sign-in callback by @thomasjiangcy with @sentry-junior in [#5014](https://github.com/getsentry/junior/pull/5014)

#### Parity

- Prove that Turns never mix owners on both engines by @thomasjiangcy with @sentry-junior in [#5092](https://github.com/getsentry/junior/pull/5092)
- Prove a dashboard reply push on both engines by @thomasjiangcy with @sentry-junior in [#5084](https://github.com/getsentry/junior/pull/5084)
- Prove a dashboard reply notice on both engines by @sentry-junior in [#5081](https://github.com/getsentry/junior/pull/5081)
- Move two MCP rows to parity by @thomasjiangcy with @sentry-junior in [#5063](https://github.com/getsentry/junior/pull/5063)
- Prove a dashboard reply in a Slack thread stays off Slack by @thomasjiangcy with @sentry-junior in [#5073](https://github.com/getsentry/junior/pull/5073)
- Prove Turn start, end and failure rows on both engines by @sentry-junior in [#5072](https://github.com/getsentry/junior/pull/5072)
- Prove the system prompt order and <disabled-tools> on both engines by @sentry-junior in [#5061](https://github.com/getsentry/junior/pull/5061)
- Prove three Slack reply delivery rows on both engines by @thomasjiangcy with @sentry-junior in [#5059](https://github.com/getsentry/junior/pull/5059)
- Let an Admin connect and disconnect a service account in the engine fixture by @thomasjiangcy with @sentry-junior in [#5068](https://github.com/getsentry/junior/pull/5068)
- Prove five Turn lifecycle rows on both engines by @sentry-junior in [#5060](https://github.com/getsentry/junior/pull/5060)
- Prove quiet Event notes on both engines by @thomasjiangcy with @sentry-junior in [#5056](https://github.com/getsentry/junior/pull/5056)
- Prove the AI Gateway session per Conversation on both engines by @thomasjiangcy with @sentry-junior in [#5064](https://github.com/getsentry/junior/pull/5064)
- Advance the timer case by the exported claim length by @sentry-junior in [#5067](https://github.com/getsentry/junior/pull/5067)
- Prove reply cleanup and delivered-reply redelivery on both engines by @sentry-junior in [#5069](https://github.com/getsentry/junior/pull/5069)
- Prove the automated-Turn limit holds a child and skips the notice by @thomasjiangcy with @sentry-junior in [#5036](https://github.com/getsentry/junior/pull/5036)
- Prove plugin system guidance and the tool-call limit on both engines by @sentry-junior in [#5071](https://github.com/getsentry/junior/pull/5071)
- Prove six Slack intake rows on both engines by @sentry-junior in [#5058](https://github.com/getsentry/junior/pull/5058)
- Give the fixture's Slack messages real-clock timestamps by @thomasjiangcy with @sentry-junior in [#5019](https://github.com/getsentry/junior/pull/5019)
- Stop the fixture's drain waiting out main's Event window by @sentry-junior in [#5026](https://github.com/getsentry/junior/pull/5026)
- Run sandbox tools on both engines with a local sandbox provider by @sentry-junior in [#5022](https://github.com/getsentry/junior/pull/5022)
- Prove the stop and wake-failure Slack receipt rows on both engines by @sentry-junior in [#5009](https://github.com/getsentry/junior/pull/5009)
- Advance time past the Event wait instead of waiting 30s by @thomasjiangcy with @sentry-junior in [#5000](https://github.com/getsentry/junior/pull/5000)
- Import the wait wake's key prefix in drain() by @sentry-junior in [#4994](https://github.com/getsentry/junior/pull/4994)
- Prove the Slack processing-reaction rows on both engines by @sentry-junior in [#4993](https://github.com/getsentry/junior/pull/4993)
- Let the engine fixture take plugins, limits and Guardian by @sentry-junior in [#4989](https://github.com/getsentry/junior/pull/4989)
- Prove Automation run settlement on both engines by @thomasjiangcy with @sentry-junior in [#4971](https://github.com/getsentry/junior/pull/4971)
- Prove Slack intake rows on both Turn engines by @sentry-junior in [#4851](https://github.com/getsentry/junior/pull/4851)
- Record what the agent model gets in the engine fixture by @sentry-junior in [#4853](https://github.com/getsentry/junior/pull/4853)
- Prove an Event Turn's reply posts to the Location on both engines by @thomasjiangcy with @sentry-junior in [#4881](https://github.com/getsentry/junior/pull/4881)

#### Pi

- Answer plugin, metadata, and image model calls at the HTTP edge by @thomasjiangcy with @sentry-junior in [#4962](https://github.com/getsentry/junior/pull/4962)
- Resolve real gateway models in unit and component tests by @thomasjiangcy with @sentry-junior in [#4957](https://github.com/getsentry/junior/pull/4957)

#### Other

- (agent) Drop the pi client mocks from agent run and plugin hook tests by @thomasjiangcy with @sentry-junior in [#4965](https://github.com/getsentry/junior/pull/4965)
- (api) Walk the subtree once per conversation detail by @BYK with @sentry-junior in [#4902](https://github.com/getsentry/junior/pull/4902)
- (architecture) Catch gateway fakes that keep their URL in a constant by @thomasjiangcy with @sentry-junior in [#4972](https://github.com/getsentry/junior/pull/4972)
- (auth) Run OAuth and MCP auth tests on the real app state by @thomasjiangcy with @sentry-junior in [#4999](https://github.com/getsentry/junior/pull/4999)
- (automations) Store each Automation's Destination id by @BYK with @sentry-junior in [#5032](https://github.com/getsentry/junior/pull/5032)
- (conversations) Read transcript pages backward in seq windows by @BYK with @sentry-junior in [#4907](https://github.com/getsentry/junior/pull/4907)
- (db) Index the tool starts of a transcript page by @BYK with @sentry-junior in [#4900](https://github.com/getsentry/junior/pull/4900)
- (deps) Bump Sentry JavaScript SDK to 11.23.0 by @sentry-junior in [#5034](https://github.com/getsentry/junior/pull/5034)
- (event-search) Run the heartbeat backfill at most every 15 minutes by @BYK with @sentry-junior in [#4904](https://github.com/getsentry/junior/pull/4904)
- (example) Run the example app's entry point in its own process by @thomasjiangcy with @sentry-junior in [#5007](https://github.com/getsentry/junior/pull/5007)
- (harness) Read the clock before a delayed delivery re-sends by @sentry-junior in [#5066](https://github.com/getsentry/junior/pull/5066)
- (ios) Name the iOS jobs for what they run by @armcknight with @sentry-junior in [#4823](https://github.com/getsentry/junior/pull/4823)
- (junior) Move composition and dispatch tests to integration by @thomasjiangcy with @sentry-junior in [#4996](https://github.com/getsentry/junior/pull/4996)
- (plugins) Read plugin and skill roots from app paths by @thomasjiangcy with @sentry-junior in [#4960](https://github.com/getsentry/junior/pull/4960)
- (prompt) Read app home files from app paths by @thomasjiangcy with @sentry-junior in [#4978](https://github.com/getsentry/junior/pull/4978)
- (queue) Run queue, Slack, state and checkpoint tests on the real app state by @thomasjiangcy with @sentry-junior in [#5012](https://github.com/getsentry/junior/pull/5012)
- (slack) Give the default auth.test bot its own user id by @thomasjiangcy with @sentry-junior in [#4877](https://github.com/getsentry/junior/pull/4877)
- (test) Run integration tests on 4 workers by @thomasjiangcy with @sentry-junior in [#5008](https://github.com/getsentry/junior/pull/5008)
- Drop a second send of a plugin task in the engine fixture by @sentry-junior in [#5086](https://github.com/getsentry/junior/pull/5086)
- Move agent-run sandbox tests to parity tests by @thomasjiangcy with @sentry-junior in [#5065](https://github.com/getsentry/junior/pull/5065)
- Move MCP progressive loading tests to parity tests by @thomasjiangcy with @sentry-junior in [#5057](https://github.com/getsentry/junior/pull/5057)
- Move agent-run continuation tests to parity tests by @thomasjiangcy with @sentry-junior in [#5054](https://github.com/getsentry/junior/pull/5054)
- Refuse the live AI Gateway in Junior's own tests by @thomasjiangcy with @sentry-junior in [#5050](https://github.com/getsentry/junior/pull/5050)
- Add a sandboxProvider seam on the app context by @thomasjiangcy with @sentry-junior in [#5003](https://github.com/getsentry/junior/pull/5003)
- Delete tests that assert only internals by @thomasjiangcy with @sentry-junior in [#4991](https://github.com/getsentry/junior/pull/4991)

## 0.327.0

Users gain broader tool, messaging, web, and management capabilities, while corrected behavior and consistency work reduce friction across operations.

### New Features ✨

Core gains compatible tools, telemetry, Slack context, skills, and web access; dashboards and Guardian workflows improve participant, archive, and instruction management.

#### Core

- Give core tool calls main's span attributes and failure reports by @thomasjiangcy with @sentry-junior in [#4868](https://github.com/getsentry/junior/pull/4868)
- Report core Turn failures to Sentry under main's names by @thomasjiangcy with @sentry-junior in [#4844](https://github.com/getsentry/junior/pull/4844)
- Give core Turns main's tool catalog, searchTools and executeTool by @sentry-junior in [#4852](https://github.com/getsentry/junior/pull/4852)
- Show a core Turn its Slack thread's context by @sentry-junior in [#4850](https://github.com/getsentry/junior/pull/4850)
- Give core Turns main's direct plugin tools and plugin hooks by @sentry-junior in [#4840](https://github.com/getsentry/junior/pull/4840)
- Give core Turns loadSkill, the skills catalog and the web tools by @thomasjiangcy with @sentry-junior in [#4813](https://github.com/getsentry/junior/pull/4813)

#### Dashboard

- Manage Participants in one dialog by @dcramer with @sentry-junior in [#4854](https://github.com/getsentry/junior/pull/4854)
- Show related conversations in turn context as readable rows by @dcramer with @sentry-junior in [#4848](https://github.com/getsentry/junior/pull/4848)
- Show archived state and Space archive progress by @dcramer with @sentry-junior in [#4847](https://github.com/getsentry/junior/pull/4847)

#### Other

- (guardian) Add the agent Guardian, call facts, and the design evals by @dcramer with @sentry-junior in [#4539](https://github.com/getsentry/junior/pull/4539)
- (spaces) Make the Space description its standing instructions by @dcramer with @sentry-junior in [#4831](https://github.com/getsentry/junior/pull/4831)

### Bug Fixes 🐛

Core input, authentication, dashboard controls, database cleanup, iOS Inbox subjects, Slack bot permissions, and Guardian review behavior are corrected.

#### Core

- Find a Turn's first inputs when one joins during the step by @sentry-junior in [#4869](https://github.com/getsentry/junior/pull/4869)
- Write a bot's message with no author Identity by @sentry-junior in [#4829](https://github.com/getsentry/junior/pull/4829)
- Join the Slack thread of a core Turn's Slack input by @thomasjiangcy with @sentry-junior in [#4824](https://github.com/getsentry/junior/pull/4824)
- Keep needs_input while a sign-in waits, and close sign-ins a Turn left open by @sentry-junior in [#4816](https://github.com/getsentry/junior/pull/4816)

#### Dashboard

- Center the Invite icon in its circle by @dcramer with @sentry-junior in [#4845](https://github.com/getsentry/junior/pull/4845)
- Show a pointer on dropdown and context menu items by @dcramer with @sentry-junior in [#4800](https://github.com/getsentry/junior/pull/4800)
- Size the In flight pin like a Space tile by @dcramer with @sentry-junior in [#4842](https://github.com/getsentry/junior/pull/4842)

#### Other

- (dashboard-e2e) Wait for hover tooltips to close before a screenshot by @sentry-junior in [#4738](https://github.com/getsentry/junior/pull/4738)
- (db) Let in-flight title saves finish before closeDb closes the pool by @sentry-junior in [#4836](https://github.com/getsentry/junior/pull/4836)
- (ios) Show Inbox item subjects like the MCP view after #4164 by @armcknight with @sentry-junior in [#4519](https://github.com/getsentry/junior/pull/4519)
- (slack) Trust a bot mention only when the app lists the bot by @sentry-junior in [#4822](https://github.com/getsentry/junior/pull/4822)
- (todos) Stop Guardian from reviewing To-do changes by @dcramer with @sentry-junior in [#4865](https://github.com/getsentry/junior/pull/4865)

### Documentation 📚

- (design) Record that Inbox items store their owner by @thomasjiangcy with @sentry-junior in [#4864](https://github.com/getsentry/junior/pull/4864)

### Internal Changes 🔧

Parity tests broaden; privacy defaults, cache segmentation, source limits, dashboard details, emulation, ownership, iOS jobs, and memory indexing become more consistent.

#### Parity

- Prove the Slack stop keyword on core by @sentry-junior in [#4841](https://github.com/getsentry/junior/pull/4841)
- Run parity tests on both Turn engines by @thomasjiangcy with @sentry-junior in [#4812](https://github.com/getsentry/junior/pull/4812)

#### Other

- (agents) Unify visibility, cache-warming, and turn-limit rules for children by @dcramer with @sentry-junior in [#4452](https://github.com/getsentry/junior/pull/4452)
- (dashboard) Show the full Conversation summary in details by @dcramer with @sentry-junior in [#4855](https://github.com/getsentry/junior/pull/4855)
- (deps) Bump emulate to 0.15.0 by @thomasjiangcy with @sentry-junior in [#4828](https://github.com/getsentry/junior/pull/4828)
- (inbox) Store each Inbox item's owner and read it from the row by @thomasjiangcy with @sentry-junior in [#4859](https://github.com/getsentry/junior/pull/4859)
- (ios) Start a bundled mock server with no pnpm install, and build before the boot by @armcknight with @sentry-junior in [#4835](https://github.com/getsentry/junior/pull/4835)
- (memory) Check for missing vectors from an index by @dcramer with @sentry-junior in [#4857](https://github.com/getsentry/junior/pull/4857)

## 0.326.0

Users gain more predictable tool execution, navigation, search, caching, and documentation behavior, while integrations need targeted API and review updates.

### New Features ✨

Notion removes mcp.allowedTools; review non-read tools, explicitly request destructive/schema changes; migrate leadConversationId to rootConversationId; Space roots accept any conversation kind.

#### Automations

- Add listAutomationRuns to list an automation's past runs by @dcramer with @sentry-junior in [#4826](https://github.com/getsentry/junior/pull/4826)
- Let event automations move by @dcramer with @sentry-junior in [#4818](https://github.com/getsentry/junior/pull/4818)

#### Core

- Act with the delegated credential subject on core Turns by @thomasjiangcy with @sentry-junior in [#4735](https://github.com/getsentry/junior/pull/4735)
- Let a Turn wait on opaque reasons by @thomasjiangcy with @sentry-junior in [#4737](https://github.com/getsentry/junior/pull/4737)

#### Dashboard

- List every agent, To-do, and link in Conversation details by @dcramer with @sentry-junior in [#4830](https://github.com/getsentry/junior/pull/4830)
- Lead pinned In flight rows with a pin by @dcramer with @sentry-junior in [#4804](https://github.com/getsentry/junior/pull/4804)
- Fold every Event message into transcript activity by @dcramer with @sentry-junior in [#4799](https://github.com/getsentry/junior/pull/4799)

#### Turn Steps

- Continue a core Turn when its sign-in completes by @thomasjiangcy with @sentry-junior in [#4794](https://github.com/getsentry/junior/pull/4794)
- Gate sign-in for core Turn sandbox calls by @thomasjiangcy with @sentry-junior in [#4779](https://github.com/getsentry/junior/pull/4779)

#### Other

- (agents) List the other runs of an Automation as a run's siblings by @dcramer with @sentry-junior in [#4814](https://github.com/getsentry/junior/pull/4814)
- (notion) Expose every Notion MCP tool and skip review for known reads by @dcramer with @sentry-junior in [#4806](https://github.com/getsentry/junior/pull/4806)
- (spaces) Let a Space's root be any kind by @dcramer with @sentry-junior in [#4777](https://github.com/getsentry/junior/pull/4777)

### Bug Fixes 🐛

Execution statuses, Slack waits, interface feedback, GitHub queues, iOS navigation, search, agent guidance, Guardian prompts, and telemetry now behave more consistently.

#### Conversations

- Fail stored work when the heartbeat finds its record lost by @dcramer with @sentry-junior in [#4798](https://github.com/getsentry/junior/pull/4798)
- Do not store the execution on a lease check-in by @szokeasaurusrex with @sentry-junior in [#4782](https://github.com/getsentry/junior/pull/4782)
- Show failed when work stops after repeated lost workers by @dcramer with @sentry-junior in [#4769](https://github.com/getsentry/junior/pull/4769)
- End `working` when queued work ends with no Turn by @dcramer with @sentry-junior in [#4755](https://github.com/getsentry/junior/pull/4755)

#### Core

- Send another app's bot no sign-in link by @thomasjiangcy with @sentry-junior in [#4817](https://github.com/getsentry/junior/pull/4817)
- Store a wait's deadline on the database clock by @thomasjiangcy with @sentry-junior in [#4791](https://github.com/getsentry/junior/pull/4791)

#### Dashboard

- Show desktop toasts in the top-right corner by @dcramer with @sentry-junior in [#4825](https://github.com/getsentry/junior/pull/4825)
- Draw the working ring and its ripple as one SVG by @dcramer with @sentry-junior in [#4819](https://github.com/getsentry/junior/pull/4819)
- Ripple every working ring in step by @szokeasaurusrex with @sentry-junior in [#4788](https://github.com/getsentry/junior/pull/4788)
- Center the working ripple on its ring by @szokeasaurusrex with @sentry-junior in [#4780](https://github.com/getsentry/junior/pull/4780)

#### GitHub

- Send a failed merge queue suite to its pull request by @sentry-junior in [#4787](https://github.com/getsentry/junior/pull/4787)
- Give no merge ask after the merge queue's checks fail by @BYK with @sentry-junior in [#4783](https://github.com/getsentry/junior/pull/4783)
- Read check suite match keys once per delivery by @BYK with @sentry-junior in [#4694](https://github.com/getsentry/junior/pull/4694)

#### iOS

- Fix the header Back, and use iPhone Duo's vertical bar for Back and the composer by @rahulchhabria and @armcknight with @sentry-junior in [#4632](https://github.com/getsentry/junior/pull/4632)
- Show the stored Conversation status roll-up by @dcramer with @sentry-junior in [#4754](https://github.com/getsentry/junior/pull/4754)

#### Search

- Embed every missing event of a Turn and stop the backfill's lexeme scan by @BYK with @sentry-junior in [#4699](https://github.com/getsentry/junior/pull/4699)
- Drop meaning candidates farther than 0.70 by @BYK with @sentry-junior in [#4747](https://github.com/getsentry/junior/pull/4747)

#### Other

- (agents) ListAgents reports the stored Conversation status by @dcramer with @sentry-junior in [#4756](https://github.com/getsentry/junior/pull/4756)
- (annotations) Link only objects that a Conversation changes by @dcramer and @BYK with @sentry-junior in [#4499](https://github.com/getsentry/junior/pull/4499)
- (guardian) Do not re-ask after a question card answers an ask by @dcramer with @sentry-junior in [#4810](https://github.com/getsentry/junior/pull/4810)
- (heartbeat) Read Automation alerts and plugin item closes in one statement each by @BYK with @sentry-junior in [#4693](https://github.com/getsentry/junior/pull/4693)
- (slack) Bind the Identity of an allowed bot's mention at ingress by @thomasjiangcy with @sentry-junior in [#4808](https://github.com/getsentry/junior/pull/4808)
- (steering) Ask a person only when the work needs their answer by @dcramer with @sentry-junior in [#4774](https://github.com/getsentry/junior/pull/4774)
- (telemetry) Report Redis state value commands as cache spans by @BYK with @sentry-junior in [#4701](https://github.com/getsentry/junior/pull/4701)

### Documentation 📚

- (design) Record deleted-card gap for Annotations by @BYK with @sentry-junior in [#4834](https://github.com/getsentry/junior/pull/4834)

### Internal Changes 🔧

Feed and annotation searches, database access, iOS testing, object reads, memory storage, status parity, and agent guidance are more efficient and consistent.

#### Dashboard

- Walk roots in feed order for a person's feed by @BYK with @sentry-junior in [#4695](https://github.com/getsentry/junior/pull/4695)
- Read feed search word matches from the search index by @sentry-junior in [#4785](https://github.com/getsentry/junior/pull/4785)
- Match feed search Annotations through the root index by @BYK with @sentry-junior in [#4707](https://github.com/getsentry/junior/pull/4707)

#### DB

- Read the last seq, personal spend, and missing memory vectors without full reads by @BYK with @sentry-junior in [#4698](https://github.com/getsentry/junior/pull/4698)
- Index the event search reads of what to embed by @BYK with @sentry-junior in [#4697](https://github.com/getsentry/junior/pull/4697)

#### iOS

- Take every screenshot in the UI test so none shows the launch screen by @armcknight with @sentry-junior in [#4820](https://github.com/getsentry/junior/pull/4820)
- Upload the screenshots before the simulator delete by @armcknight with @sentry-junior in [#4807](https://github.com/getsentry/junior/pull/4807)
- Stop bumping the iOS version at each release by @armcknight with @sentry-junior in [#4688](https://github.com/getsentry/junior/pull/4688)
- Sign in without the browser sheet and keep UI test diagnostics by @armcknight with @sentry-junior in [#4378](https://github.com/getsentry/junior/pull/4378)

#### Objects

- Read a page's missed Conversation cards in one batch by @sentry-junior in [#4784](https://github.com/getsentry/junior/pull/4784)
- Read the cache entries of a page of cards in one round trip by @BYK with @sentry-junior in [#4705](https://github.com/getsentry/junior/pull/4705)

#### Other

- (auth) Pin main's sign-in failure texts by @thomasjiangcy with @sentry-junior in [#4790](https://github.com/getsentry/junior/pull/4790)
- (conversations) Show the stored status in child agent lists and search by @dcramer with @sentry-junior in [#4776](https://github.com/getsentry/junior/pull/4776)
- (memory) Store memory vectors in their rows and use planner defaults by @BYK with @sentry-junior in [#4703](https://github.com/getsentry/junior/pull/4703)
- (parity) Point the status rows at the stored Conversation status by @sentry-junior in [#4795](https://github.com/getsentry/junior/pull/4795)
- (prompt) Keep writes in one agent and cut steering that repeats another home by @dcramer with @sentry-junior in [#4771](https://github.com/getsentry/junior/pull/4771)

## 0.325.0

Junior now presents clearer conversation and event behavior, prevents oversized sequences, improves guidance, and keeps review evaluations within runtime limits.

### New Features ✨

Conversations use consistent stored statuses and roll-ups; Core Turns receive richer context and review handling.

#### Conversations

- Read stored Conversation status by @dcramer with @sentry-junior in [#4746](https://github.com/getsentry/junior/pull/4746)
- Store each Conversation's status by @dcramer with @sentry-junior in [#4692](https://github.com/getsentry/junior/pull/4692)

#### Core

- Review core Turn tool calls with main's Guardian by @thomasjiangcy with @sentry-junior in [#4725](https://github.com/getsentry/junior/pull/4725)
- Send main's Turn context and current instruction on core Turns by @thomasjiangcy with @sentry-junior in [#4721](https://github.com/getsentry/junior/pull/4721)

### Bug Fixes 🐛

- (conversations) Reject event seqs past the seq column's range by @MathurAditya724 with @sentry-junior in [#4745](https://github.com/getsentry/junior/pull/4745)

### Documentation 📚

- Say that a child agent's Quiet Events start a Turn by @sentry-junior in [#4741](https://github.com/getsentry/junior/pull/4741)

### Internal Changes 🔧

- (evals) Split the PR review evals so shard 3/4 fits its budget by @dcramer with @sentry-junior in [#4716](https://github.com/getsentry/junior/pull/4716)

## 0.324.0

Junior now builds applications with owned resources, adds wake and Linear capabilities, clarifies failures and documentation, and requires context-based runtime setup.

### Breaking Changes 🛠

- (app) Build a real app context that owns its resources by @thomasjiangcy with @sentry-junior in [#4669](https://github.com/getsentry/junior/pull/4669)
- (config) Delete the botConfig Proxy by @thomasjiangcy with @sentry-junior in [#4673](https://github.com/getsentry/junior/pull/4673)

### New Features ✨

- (core) Place inputs in the wake loop instead of at intake by @thomasjiangcy with @sentry-junior in [#4711](https://github.com/getsentry/junior/pull/4711)
- (dashboard) Show needs-you and failed as small solid dots by @dcramer with @sentry-junior in [#4713](https://github.com/getsentry/junior/pull/4713)
- (linear) Skip review for the rest of Linear's read tools by @dcramer with @sentry-junior in [#4709](https://github.com/getsentry/junior/pull/4709)

### Bug Fixes 🐛

- (core) Fail a Turn whose final reply has no text by @thomasjiangcy with @sentry-junior in [#4715](https://github.com/getsentry/junior/pull/4715)
- (events) Report no Quiet Events on a child agent's Watch by @dcramer with @sentry-junior in [#4712](https://github.com/getsentry/junior/pull/4712)

### Documentation 📚

- (design) Drop general Conversation behavior from lead.md by @dcramer with @sentry-junior in [#4714](https://github.com/getsentry/junior/pull/4714)

### Internal Changes 🔧

#### Config

- Pass the app context to agent runs, Slack turns, and tools by @thomasjiangcy with @sentry-junior in [#4672](https://github.com/getsentry/junior/pull/4672)
- Read config only from the installed app context by @thomasjiangcy with @sentry-junior in [#4670](https://github.com/getsentry/junior/pull/4670)

## 0.323.0

Junior makes operational state easier to understand, stops unsafe work more reliably, improves mobile views, and requires care when rolling back database releases.

### New Features ✨

#### Dashboard

- Move the Participants and cost row to the top of Conversation details by @dcramer with @sentry-junior in [#4696](https://github.com/getsentry/junior/pull/4696)
- Show one status indicator for Conversations and Spaces by @dcramer with @sentry-junior in [#4642](https://github.com/getsentry/junior/pull/4642)

### Bug Fixes 🐛

Archiving halts agent work safely, pages load sooner, child-agent events run correctly, and obsolete space fields are removed.

#### Agents

- Keep a person's message sent after an archive's stop by @sentry-junior in [#4700](https://github.com/getsentry/junior/pull/4700)
- Stop the archived tree when archiveAgent archives a child by @dcramer with @sentry-junior in [#4691](https://github.com/getsentry/junior/pull/4691)

#### Other

- (dashboard) Start the outline and waiting reads with the Conversation page by @sentry-junior in [#4620](https://github.com/getsentry/junior/pull/4620)
- (events) Start a Turn for every Watch Event of a child agent by @dcramer with @sentry-junior in [#4708](https://github.com/getsentry/junior/pull/4708)
- (spaces) Drop the legacy junior_spaces name, visibility, and archived_at columns by @dcramer with @sentry-junior in [#4686](https://github.com/getsentry/junior/pull/4686)

### Documentation 📚

Design and documentation clarify conversation status rules, lifecycle indicators, roll-ups, and the refreshed documentation experience.

#### Design

- Clarify which Turns can end quietly by @dcramer with @sentry-junior in [#4710](https://github.com/getsentry/junior/pull/4710)
- Specify stored Conversation status and roll-ups by @dcramer with @sentry-junior in [#4640](https://github.com/getsentry/junior/pull/4640)

#### Other

- Restyle the docs site in Junior's Product style by @dcramer with @sentry-junior in [#4706](https://github.com/getsentry/junior/pull/4706)
- Make conversation status a Lifecycle subpage of Conversations by @dcramer with @sentry-junior in [#4702](https://github.com/getsentry/junior/pull/4702)
- Add the Conversation Status page by @dcramer with @sentry-junior in [#4690](https://github.com/getsentry/junior/pull/4690)

### Internal Changes 🔧

- (cleanup) Drop a stale tsconfig entry and an unused Inbox type by @sentry-junior in [#4674](https://github.com/getsentry/junior/pull/4674)
- (dashboard) Measure the page height only after the page settles by @dcramer with @sentry-junior in [#4704](https://github.com/getsentry/junior/pull/4704)

## 0.322.0

Junior expands user workflows, corrects stale and unsafe behavior, clarifies setup, and strengthens testing, data boundaries, screenshot stability, and queue deduplication.

### New Features ✨

Users can find Spaces, manage focused Inbox questions, choose the Turn engine, and see richer provider-backed cards.

#### Dashboard

- Find Spaces in the command palette by @dcramer with @sentry-junior in [#4639](https://github.com/getsentry/junior/pull/4639)
- Give Conversations the Space icon and name the Lead as Junior by @dcramer with @sentry-junior in [#4641](https://github.com/getsentry/junior/pull/4641)

#### Inbox

- Ask a person with askUserQuestion by @BYK with @sentry-junior in [#4534](https://github.com/getsentry/junior/pull/4534)
- Let anyone who can answer a public question dismiss it by @BYK with @sentry-junior in [#4638](https://github.com/getsentry/junior/pull/4638)
- Store who answered a question and when on the question by @BYK with @sentry-junior in [#4628](https://github.com/getsentry/junior/pull/4628)

#### Other

- (core) Add JUNIOR_TURN_ENGINE to send inputs to the core Turn engine by @thomasjiangcy with @sentry-junior in [#4622](https://github.com/getsentry/junior/pull/4622)
- (github) Show author, reviewers, approvers, and assignees on PR cards by @BYK with @sentry-junior in [#4656](https://github.com/getsentry/junior/pull/4656)
- (mcp) Label Spaces in searchConversations rows by @dcramer with @sentry-junior in [#4683](https://github.com/getsentry/junior/pull/4683)
- (plugins) Show cached Sentry issue and Google cards on page loads by @BYK with @sentry-junior in [#4650](https://github.com/getsentry/junior/pull/4650)

### Bug Fixes 🐛

Dashboard, cache, GitHub, Inbox, wake, consent, and queue behavior now handle waits, stale data, recovery, and identifiers more safely.

#### Cache

- End provider cache loads before their waiters give up by @BYK with @sentry-junior in [#4651](https://github.com/getsentry/junior/pull/4651)
- Load in a busy waiter that has no stale value by @BYK with @sentry-junior in [#4645](https://github.com/getsentry/junior/pull/4645)
- Stop a waiter from loading when another load holds the lock by @BYK with @sentry-junior in [#4644](https://github.com/getsentry/junior/pull/4644)

#### Dashboard

- Show only work that can need you in Conversation details by @dcramer with @sentry-junior in [#4661](https://github.com/getsentry/junior/pull/4661)
- Recover when a page's code fails to load by @thomasjiangcy with @sentry-junior in [#4664](https://github.com/getsentry/junior/pull/4664)
- Keep a pane row as the origin of a Conversation it reopens by @BYK with @sentry-junior in [#4654](https://github.com/getsentry/junior/pull/4654)
- Render page loads from stored cards only, and give egress a deadline by @BYK and @dcramer with @sentry-junior in [#4633](https://github.com/getsentry/junior/pull/4633)
- Show the Dismiss note only in its tooltip by @BYK with @sentry-junior in [#4634](https://github.com/getsentry/junior/pull/4634)

#### GitHub

- Keep App reviewers and skip stale merge state in cache writes by @BYK with @sentry-junior in [#4653](https://github.com/getsentry/junior/pull/4653)
- Keep cached pull request cards right from webhooks by @BYK with @sentry-junior in [#4649](https://github.com/getsentry/junior/pull/4649)

#### Inbox

- Say what ends each snooze on its Snoozed row by @BYK with @sentry-junior in [#4646](https://github.com/getsentry/junior/pull/4646)
- Name the person who answered in the inbox item answer by @BYK with @sentry-junior in [#4627](https://github.com/getsentry/junior/pull/4627)

#### Other

- (conversations) Complete an empty wake on a Conversation with a local Destination by @BYK with @sentry-junior in [#4648](https://github.com/getsentry/junior/pull/4648)
- (core) Stop by sent time, and drop input sent before a stop by @thomasjiangcy with @sentry-junior in [#4667](https://github.com/getsentry/junior/pull/4667)
- (mcp) End MCP consent with a redirect page by @sergical with @sentry-junior in [#3152](https://github.com/getsentry/junior/pull/3152)
- (queue) Hash Vercel Queue idempotency keys over 256 characters by @BYK with @sentry-junior in [#4647](https://github.com/getsentry/junior/pull/4647)

### Documentation 📚

- (design) Drop dashboard layout from the Spaces design by @dcramer with @sentry-junior in [#4684](https://github.com/getsentry/junior/pull/4684)
- (policies) Pass the app context instead of reading app globals by @thomasjiangcy with @sentry-junior in [#4662](https://github.com/getsentry/junior/pull/4662)

### Internal Changes 🔧

Checks, data access, parity tracking, conversation reads, screenshots, and queue identifiers now follow clearer operational boundaries.

#### Evals

- Run integration evals when a plugin they load changes by @BYK with @sentry-junior in [#4659](https://github.com/getsentry/junior/pull/4659)
- Answer the pull request card query in the GitHub fixtures by @BYK with @sentry-junior in [#4658](https://github.com/getsentry/junior/pull/4658)

#### Inbox

- Read only the assigned items in the statuses a query reads by @BYK with @sentry-junior in [#4660](https://github.com/getsentry/junior/pull/4660)
- Make Resume a merge conflict kind action, read asks from item history by @BYK with @sentry-junior in [#4608](https://github.com/getsentry/junior/pull/4608)

#### Other

- (agents) Add planner, third-party, and feature isolation rules by @dcramer with @sentry-junior in [#4636](https://github.com/getsentry/junior/pull/4636)
- (checks) Ratchet module getters, module state, and Junior module mocks by @thomasjiangcy with @sentry-junior in [#4663](https://github.com/getsentry/junior/pull/4663)
- (conversations) Read a Conversation's starter from its stored root by @BYK with @sentry-junior in [#4631](https://github.com/getsentry/junior/pull/4631)
- (core) Add the parity behavior list and its coverage check by @thomasjiangcy with @sentry-junior in [#4666](https://github.com/getsentry/junior/pull/4666)
- (dashboard) Settle screenshots on React idle, once per view by @thomasjiangcy with @sentry-junior in [#4668](https://github.com/getsentry/junior/pull/4668)
- (queue) Keep the readable start of long Vercel Queue idempotency keys by @BYK with @sentry-junior in [#4655](https://github.com/getsentry/junior/pull/4655)

## 0.321.0

Users gain safer tool exemptions, smoother workflow and monitoring operations, plus clearer post-answer feeds and leaner Inbox handling.

### New Features ✨

- (guardian) Let a plugin list MCP tools that skip review by @dcramer with @sentry-junior in [#4570](https://github.com/getsentry/junior/pull/4570)

### Bug Fixes 🐛

- (egress) Stop plugin response reads from hanging past the limit by @BYK with @sentry-junior in [#4630](https://github.com/getsentry/junior/pull/4630)
- (lead) Act on a child's done signal instead of ending with noReply by @dcramer with @sentry-junior in [#4623](https://github.com/getsentry/junior/pull/4623)
- (sentry) Allow creating monitors through the project detectors route by @dcramer with @sentry-junior in [#4629](https://github.com/getsentry/junior/pull/4629)

### Internal Changes 🔧

- (dashboard) Remove the viewer's answer from feed rows by @dcramer and @BYK with @sentry-junior in [#4626](https://github.com/getsentry/junior/pull/4626)

## 0.320.0

Junior users get clearer work views and search, safer thread archiving, consistent product guidance, and more isolated, reliable testing.

### New Features ✨

Core history remains compatible while dashboards gain reorganized work views and wraparound transcript search.

#### Core

- Write main's reply and Turn end rows for core Turns by @thomasjiangcy with @sentry-junior in [#4618](https://github.com/getsentry/junior/pull/4618)
- Write main's message and turn_started rows for core Turns by @thomasjiangcy with @sentry-junior in [#4617](https://github.com/getsentry/junior/pull/4617)

#### Dashboard

- Split Conversation details into Needs you, Agents, To-dos, and Waiting on by @dcramer with @sentry-junior in [#4560](https://github.com/getsentry/junior/pull/4560)
- Add previous and next match arrows to transcript search by @lcian with @sentry-junior in [#4609](https://github.com/getsentry/junior/pull/4609)

### Bug Fixes 🐛

Parents can archive finished Threads despite recent messages; schema cleanup retains legacy columns one release; rollbacks to 0.317.0+ work, not 0.316.0.

#### Dashboard

- Read the viewer's feed answers once per statement by @dcramer with @sentry-junior in [#4625](https://github.com/getsentry/junior/pull/4625)
- Follow up on conversation page usability review by @dcramer with @sentry-junior in [#4621](https://github.com/getsentry/junior/pull/4621)

#### Other

- (agents) Let a parent archive a Thread that a person messaged by @dcramer with @sentry-junior in [#4569](https://github.com/getsentry/junior/pull/4569)
- (spaces) Drop junior_space_members and the legacy Space columns from the schema by @sentry-junior in [#4610](https://github.com/getsentry/junior/pull/4610)

### Documentation 📚

- (brand) Define Product and Marketing visual styles by @dcramer with @sentry-junior in [#4513](https://github.com/getsentry/junior/pull/4513)

### Internal Changes 🔧

App-scoped state and caches prevent test leakage; resets, worker emulators, SQL budgets, policy updates improve integration tests with PostgreSQL reset limits.

#### App

- Hold the bot team ids in the app context by @thomasjiangcy with @sentry-junior in [#4585](https://github.com/getsentry/junior/pull/4585)
- Hold queue clients and the team-domain cache in the app context by @thomasjiangcy with @sentry-junior in [#4579](https://github.com/getsentry/junior/pull/4579)

#### Other

- (ai) Keep one AI emulator per worker by @thomasjiangcy with @sentry-junior in [#4575](https://github.com/getsentry/junior/pull/4575)
- (env) Restore env that tests change by @thomasjiangcy with @sentry-junior in [#4574](https://github.com/getsentry/junior/pull/4574)
- (migrations) Restore the index and trigger the subject migration test drops by @thomasjiangcy with @sentry-junior in [#4582](https://github.com/getsentry/junior/pull/4582)
- (policy) Drop leftovers of searchConversations and setConversationVisibility by @sentry-junior in [#4624](https://github.com/getsentry/junior/pull/4624)
- (postgres) Keep planner stats from leaking between tests by @thomasjiangcy with @sentry-junior in [#4580](https://github.com/getsentry/junior/pull/4580)
- (sentry) Bind the Sentry client before each test by @thomasjiangcy with @sentry-junior in [#4581](https://github.com/getsentry/junior/pull/4581)
- (slack) Hold the Slack user cache in the app context by @thomasjiangcy with @sentry-junior in [#4614](https://github.com/getsentry/junior/pull/4614)
- (sql) Count only the measured call's statements in SQL budgets by @thomasjiangcy with @sentry-junior in [#4587](https://github.com/getsentry/junior/pull/4587)
- (titles) Finish title work before each test ends by @thomasjiangcy with @sentry-junior in [#4612](https://github.com/getsentry/junior/pull/4612)
- Run integration tests without per-file isolation by @thomasjiangcy with @sentry-junior in [#4615](https://github.com/getsentry/junior/pull/4615)
- Restore the app context after tests that build the app by @thomasjiangcy with @sentry-junior in [#4613](https://github.com/getsentry/junior/pull/4613)

## 0.319.0

Junior broadens Slack, Turn spending, GitHub Inbox, Space, and linting workflows; resolves rerun, cutoff, access, search, mobile, and visibility problems; clarifies documentation; and tightens delivery, testing, parsing, policies, and dashboard notices.

### New Features ✨

Slack replies, Turn spending, GitHub Inbox synchronization, and a new oxlint rule expand core workflows.

#### Core

- Send core Turn replies to Slack by @sentry-junior in [#4590](https://github.com/getsentry/junior/pull/4590)
- Record each core Turn's spend for the dashboard by @thomasjiangcy with @sentry-junior in [#4578](https://github.com/getsentry/junior/pull/4578)

#### GitHub

- Remove the person who dismisses a PR item from its reviewers by @BYK with @sentry-junior in [#4312](https://github.com/getsentry/junior/pull/4312)
- Add an Inbox item for the assignees of an issue Junior opened by @BYK with @sentry-junior in [#4308](https://github.com/getsentry/junior/pull/4308)

#### Other

- (lint) Flag or() over several inArray subqueries by @BYK with @sentry-junior in [#4598](https://github.com/getsentry/junior/pull/4598)

### Bug Fixes 🐛

Turn reruns and cutoff errors improve replies; Inbox, GitHub, access, Guardian reviews, search, and mobile behavior receive fixes.

#### Core

- Answer an input that arrives during the final reply in one reply by @thomasjiangcy with @sentry-junior in [#4577](https://github.com/getsentry/junior/pull/4577)
- Fail the Turn when its reply hits the output token limit by @thomasjiangcy with @sentry-junior in [#4572](https://github.com/getsentry/junior/pull/4572)

#### Dashboard

- Show hover cards for the Related links of Inbox items by @BYK with @sentry-junior in [#4604](https://github.com/getsentry/junior/pull/4604)
- Hint will-change on a drawer only while it is swiped by @BYK with @sentry-junior in [#4600](https://github.com/getsentry/junior/pull/4600)
- Keep an open hover card open while the pointer moves in an Inbox list by @BYK with @sentry-junior in [#4586](https://github.com/getsentry/junior/pull/4586)
- Fix six conversation page usability gaps by @dcramer with @sentry-junior in [#4566](https://github.com/getsentry/junior/pull/4566)

#### GitHub

- Give stacked and queued PRs no merge ask by @BYK with @sentry-junior in [#4589](https://github.com/getsentry/junior/pull/4589)
- Count a person's base change as activity for merge conflict fixes by @BYK with @sentry-junior in [#4591](https://github.com/getsentry/junior/pull/4591)

#### Inbox

- Snooze to this morning when picked before 06:00 by @BYK with @sentry-junior in [#4595](https://github.com/getsentry/junior/pull/4595)
- Record the author Identity on take and dismiss Messages by @lcian with @sentry-junior in [#4567](https://github.com/getsentry/junior/pull/4567)

#### Other

- (attachments) Load attachments of Conversations this one can read by @BYK with @sentry-junior in [#4584](https://github.com/getsentry/junior/pull/4584)
- (guardian) Review MCP calls that the server marks read-only by @dcramer with @sentry-junior in [#4568](https://github.com/getsentry/junior/pull/4568)
- (search) Measure per-Turn indexing and skip running Turns in the backfill by @BYK with @sentry-junior in [#4517](https://github.com/getsentry/junior/pull/4517)
- (spaces) Stop writing the legacy Space name, visibility and archive by @dcramer with @sentry-junior in [#4561](https://github.com/getsentry/junior/pull/4561)
- (state) Give each zod .catch fallback a fresh object by @thomasjiangcy with @sentry-junior in [#4573](https://github.com/getsentry/junior/pull/4573)

### Documentation 📚

- (inbox) Close the private Space To-do gap and cover it by @dcramer with @sentry-junior in [#4562](https://github.com/getsentry/junior/pull/4562)
- (spaces) Drop stale Space model lines and setConversationVisibility by @dcramer with @sentry-junior in [#4559](https://github.com/getsentry/junior/pull/4559)

### Internal Changes 🔧

Internal work tightens comments, delivery boundaries, dashboard testing and reads, plugin isolation, command parsing, and policy checks.

#### Comments

- Cut comments that repeat owned facts in plugins and scripts by @sentry-junior in [#4544](https://github.com/getsentry/junior/pull/4544)
- Cut comments that repeat owned facts in conversations API and cache warming by @dcramer with @sentry-junior in [#4542](https://github.com/getsentry/junior/pull/4542)

#### Core

- Fail CI when core imports host code by @sentry-junior in [#4596](https://github.com/getsentry/junior/pull/4596)
- Store a Turn's Destination without reading it by @sentry-junior in [#4593](https://github.com/getsentry/junior/pull/4593)
- End core at the commit and move delivery to the host by @thomasjiangcy with @sentry-junior in [#4565](https://github.com/getsentry/junior/pull/4565)

#### Dashboard

- Wait for the transcript to stop moving a question card before a click by @BYK with @sentry-junior in [#4605](https://github.com/getsentry/junior/pull/4605)
- Tap the related-card question after the transcript settles by @BYK with @sentry-junior in [#4601](https://github.com/getsentry/junior/pull/4601)
- Read Space states and tree needs through indexes by @BYK with @sentry-junior in [#4594](https://github.com/getsentry/junior/pull/4594)
- Scroll the To do status line in one step by @dcramer with @sentry-junior in [#4564](https://github.com/getsentry/junior/pull/4564)

#### Other

- (api) Guard dashboard read plans at scale by @BYK with @sentry-junior in [#4603](https://github.com/getsentry/junior/pull/4603)
- (app) Hold plugins in an app context instead of module globals by @thomasjiangcy with @sentry-junior in [#4563](https://github.com/getsentry/junior/pull/4563)
- (deps) Bump @sentry/api to 3.2.0 by @BYK with @sentry-junior in [#4588](https://github.com/getsentry/junior/pull/4588)
- (inbox) Read assigned items and owned-item versions through indexes by @BYK with @sentry-junior in [#4606](https://github.com/getsentry/junior/pull/4606)
- (jr-rpc) Parse jr-rpc arguments with shell-quote instead of just-bash by @thomasjiangcy with @sentry-junior in [#4571](https://github.com/getsentry/junior/pull/4571)
- (policy) Limit code comments to facts no other source owns by @dcramer with @sentry-junior in [#4537](https://github.com/getsentry/junior/pull/4537)

### Other

- Tell a Slack thread when it moves into a Space by @dcramer with @sentry-junior in [#4558](https://github.com/getsentry/junior/pull/4558)

## 0.318.0

Users get steadier mobile sheets and clearer migration checks, while Guardian review temporarily changes for two core tools and hierarchy moves require attention.

### New Features ✨

Phones gain consistent stacked bottom sheets; failed streams count toward Turn costs, and migration checks reject split leaves.

#### Dashboard

- Show phone menus, popovers, and dialogs as bottom sheets by @dcramer with @sentry-junior in [#4529](https://github.com/getsentry/junior/pull/4529)
- Move phone drawers and menus onto one bottom sheet by @dcramer with @sentry-junior in [#4520](https://github.com/getsentry/junior/pull/4520)
- Open Inbox items in a bottom sheet on phones by @dcramer with @sentry-junior in [#4514](https://github.com/getsentry/junior/pull/4514)
- List only non-Lead roots under In flight by @dcramer with @sentry-junior in [#4528](https://github.com/getsentry/junior/pull/4528)

#### Other

- (core) Count the usage of model replies that a Turn drops by @thomasjiangcy with @sentry-junior in [#4532](https://github.com/getsentry/junior/pull/4532)
- (db) Fail the migration check when a package has two migration leaves by @thomasjiangcy with @sentry-junior in [#4547](https://github.com/getsentry/junior/pull/4547)

### Bug Fixes 🐛

messageAgent skips review until new Guardian; restore approvalMode: "auto" then. Bash skips review until sandbox evals support routine work; restore it then.

#### Dashboard

- Show every agent-to-agent message as a message row by @dcramer with @sentry-junior in [#4552](https://github.com/getsentry/junior/pull/4552)
- Keep a done Conversation's drawer status neutral by @dcramer with @sentry-junior in [#4536](https://github.com/getsentry/junior/pull/4536)
- Move the pointer off before the agent messages shot by @dcramer with @sentry-junior in [#4530](https://github.com/getsentry/junior/pull/4530)

#### Guardian

- Stop reviewing messageAgent calls by @dcramer with @sentry-junior in [#4551](https://github.com/getsentry/junior/pull/4551)
- Stop reviewing bash commands by @dcramer with @sentry-junior in [#4550](https://github.com/getsentry/junior/pull/4550)

#### Other

- (agents) Pause Conversation loop Turns at the host request deadline by @sentry-junior in [#4054](https://github.com/getsentry/junior/pull/4054)
- (config) Trim entries in comma-separated env lists by @sentry-junior in [#4541](https://github.com/getsentry/junior/pull/4541)
- (conversations) Let only Participants post and Invite, with a web Join by @dcramer with @sentry-junior in [#4555](https://github.com/getsentry/junior/pull/4555)
- (db) Merge the migration leaves from #4522 and #4523 by @BYK with @sentry-junior in [#4531](https://github.com/getsentry/junior/pull/4531)
- (slack) Build thread context in the Slack provider and mark cut Messages by @dcramer with @sentry-junior in [#4515](https://github.com/getsentry/junior/pull/4515)
- (spaces) Fix the archive, restore and rename gaps from the Lead root change by @dcramer with @sentry-junior in [#4535](https://github.com/getsentry/junior/pull/4535)

### Documentation 📚

- (design) Consolidate Guardian facts, rules, asking, and audience by @dcramer with @sentry-junior in [#4525](https://github.com/getsentry/junior/pull/4525)

### Internal Changes 🔧

Lead children become plain children; public moves change, with no data migration; explicit limits.maxAgentDepth allows one fewer level below a Lead.

#### Config

- Resolve createApp settings in config instead of setters by @thomasjiangcy with @sentry-junior in [#4527](https://github.com/getsentry/junior/pull/4527)
- Remove dead DATABASE_URL guards on stat writes by @thomasjiangcy with @sentry-junior in [#4502](https://github.com/getsentry/junior/pull/4502)
- Resolve misc env settings in config by @thomasjiangcy with @sentry-junior in [#4500](https://github.com/getsentry/junior/pull/4500)

#### Other

- (agents) Batch child input drop checks and trim one-hop helpers by @dcramer with @sentry-junior in [#4450](https://github.com/getsentry/junior/pull/4450)
- (dashboard) Move the pointer off the page before every screenshot by @dcramer with @sentry-junior in [#4549](https://github.com/getsentry/junior/pull/4549)
- (evals) Serve the review reads that pull request review evals make by @dcramer with @sentry-junior in [#4518](https://github.com/getsentry/junior/pull/4518)
- (guardian) Put the current Guardian behind a Guardian interface by @dcramer with @sentry-junior in [#4538](https://github.com/getsentry/junior/pull/4538)
- (lint) Lint only changed files on pre-push by @dcramer with @sentry-junior in [#4526](https://github.com/getsentry/junior/pull/4526)
- (postgres) Keep each worker's test database for the worker's life by @thomasjiangcy with @sentry-junior in [#4553](https://github.com/getsentry/junior/pull/4553)
- (spaces) Make a Lead's children plain children by @dcramer with @sentry-junior in [#4556](https://github.com/getsentry/junior/pull/4556)
- Check only lint, format, and types on merge queue runs by @BYK with @sentry-junior in [#4533](https://github.com/getsentry/junior/pull/4533)

## 0.317.0

Junior expands execution, collaboration, observability, and guidance while correcting workflows and consolidating foundations; plugin and Space integrations require targeted updates.

### Breaking Changes 🛠

- (plugins) Split agent-hooks into a hooks module by @dcramer with @sentry-junior in [#4438](https://github.com/getsentry/junior/pull/4438)

### New Features ✨

Core controls Turn execution, dashboards clarify work, Spaces unify Leads, and telemetry captures longer sessions and provider limits.

#### Core

- Apply main's per-Turn tool-call and cost limits to core Turns by @thomasjiangcy with @sentry-junior in [#4507](https://github.com/getsentry/junior/pull/4507)
- Let host code end a Turn as failed by @thomasjiangcy with @sentry-junior in [#4506](https://github.com/getsentry/junior/pull/4506)
- Record the Turn that writes each event, and when a Turn starts by @thomasjiangcy with @sentry-junior in [#4504](https://github.com/getsentry/junior/pull/4504)
- Read only agent history for the model by @thomasjiangcy with @sentry-junior in [#4464](https://github.com/getsentry/junior/pull/4464)
- Block host tools that need review in core Turns by @thomasjiangcy with @sentry-junior in [#4443](https://github.com/getsentry/junior/pull/4443)
- Run host hooks at fixed points in a tool batch by @thomasjiangcy with @sentry-junior in [#4338](https://github.com/getsentry/junior/pull/4338)

#### Dashboard

- Hold the System page layout while stats load by @BYK with @sentry-junior in [#4491](https://github.com/getsentry/junior/pull/4491)
- List Threads in attention order with no group headings by @dcramer with @sentry-junior in [#4463](https://github.com/getsentry/junior/pull/4463)
- Auto-attach sent links to linked work and remove the Attach button by @dcramer and @BYK with @sentry-junior in [#4475](https://github.com/getsentry/junior/pull/4475)
- Add a percent view and overhead share to Spend by Actor by @BYK with @sentry-junior in [#4473](https://github.com/getsentry/junior/pull/4473)
- Show sent agent messages as message rows by @dcramer with @sentry-junior in [#4427](https://github.com/getsentry/junior/pull/4427)
- Widen the details panel by default on wide screens by @dcramer with @sentry-junior in [#4434](https://github.com/getsentry/junior/pull/4434)

#### Spaces

- Render a Lead like any root Conversation by @dcramer with @sentry-junior in [#4467](https://github.com/getsentry/junior/pull/4467)
- Show a Lead's Conversation details instead of a Space panel by @dcramer with @sentry-junior in [#4444](https://github.com/getsentry/junior/pull/4444)
- Make Space Conversations children of the Lead by @dcramer with @sentry-junior in [#4413](https://github.com/getsentry/junior/pull/4413)
- Add a listSpaces tool that finds the Spaces a person can see by @dcramer with @sentry-junior in [#4414](https://github.com/getsentry/junior/pull/4414)
- Group a Space's Threads by what they need by @dcramer with @sentry-junior in [#4416](https://github.com/getsentry/junior/pull/4416)
- Let a Space's Lead move Conversations when a person asks by @dcramer with @sentry-junior in [#4411](https://github.com/getsentry/junior/pull/4411)

#### Other

- (dev) Capture pnpm dev telemetry into a Sentry Local session by @MathurAditya724 with @sentry-junior in [#4348](https://github.com/getsentry/junior/pull/4348)
- (telemetry) Record provider rate limit headers on fetch spans by @BYK with @sentry-junior in [#4321](https://github.com/getsentry/junior/pull/4321)

### Bug Fixes 🐛

Conversation states, searches, migrations, GitHub reviews, agent results, notifications, plugins, archival, and media handling now behave correctly.

#### Conversations

- Roll a child's wait on its starter up the tree by @BYK with @sentry-junior in [#4484](https://github.com/getsentry/junior/pull/4484)
- Read person activity from the transcript only by @thomasjiangcy with @sentry-junior in [#4483](https://github.com/getsentry/junior/pull/4483)

#### Dashboard

- Keep composer typeahead open across spaces in a query by @BYK with @sentry-junior in [#4402](https://github.com/getsentry/junior/pull/4402)
- Return focus to the details trigger only when details took it by @BYK with @sentry-junior in [#4303](https://github.com/getsentry/junior/pull/4303)
- Bump Recharts to 3.11.1 so chart tooltips close by @dcramer with @sentry-junior in [#4435](https://github.com/getsentry/junior/pull/4435)
- Float people picker results over the form by @dcramer with @sentry-junior in [#4442](https://github.com/getsentry/junior/pull/4442)
- Keep focus in place when a resize closes details by @dcramer with @sentry-junior in [#4401](https://github.com/getsentry/junior/pull/4401)

#### DB

- Merge the migration leaves from #4164 and #4504 by @BYK with @sentry-junior in [#4523](https://github.com/getsentry/junior/pull/4523)
- Drop the junior_agent_invocations table by @dcramer with @sentry-junior in [#4412](https://github.com/getsentry/junior/pull/4412)

#### GitHub

- Ask for a ready draft's review before reading its next action by @BYK with @sentry-junior in [#4329](https://github.com/getsentry/junior/pull/4329)
- Resolve a bare reference to the repository that qualifies its number by @mwarkentin with @sentry-junior in [#4498](https://github.com/getsentry/junior/pull/4498)
- Run the next-action backfill again for the merge access rule by @sentry-junior in [#4476](https://github.com/getsentry/junior/pull/4476)
- Ask to merge only a requester with write access by @BYK with @sentry-junior in [#4472](https://github.com/getsentry/junior/pull/4472)
- Ask again after a long comment-only discussion by @BYK with @sentry-junior in [#4405](https://github.com/getsentry/junior/pull/4405)
- Mark agreement that waits on the reviewer as addressed, not declined by @sentry-junior in [#4437](https://github.com/getsentry/junior/pull/4437)

#### Other

- (agents) List a child's last result from its newest finished Turn by @dcramer with @sentry-junior in [#4173](https://github.com/getsentry/junior/pull/4173)
- (notifications) Skip reply notices that repeat an Inbox ask by @BYK with @sentry-junior in [#4478](https://github.com/getsentry/junior/pull/4478)
- (plugins) Say when a plugin's Turn context does not fit the budget by @dcramer with @sentry-junior in [#4415](https://github.com/getsentry/junior/pull/4415)
- (prompt) Say that watched events arrive in a later Turn by @thomasjiangcy with @sentry-junior in [#4458](https://github.com/getsentry/junior/pull/4458)
- (spaces) Wait on the person who started Space work, not the Lead's actor by @BYK with @sentry-junior in [#4477](https://github.com/getsentry/junior/pull/4477)
- (todos) Close a child's To-dos when it is archived, not on its result by @dcramer with @sentry-junior in [#4418](https://github.com/getsentry/junior/pull/4418)
- (vimeo) Stop declaring a package that ships no plugin content by @dcramer with @sentry-junior in [#4410](https://github.com/getsentry/junior/pull/4410)

### Documentation 📚

Documentation clarifies Lead-rooted Spaces, child-agent lifecycles, hand-offs, To-dos, and faster query-based performance practices.

#### Design

- Define a Space as its Lead by @dcramer with @sentry-junior in [#4462](https://github.com/getsentry/junior/pull/4462)
- Make a Space metadata on its Lead's tree, and add the Lead design by @dcramer with @sentry-junior in [#4428](https://github.com/getsentry/junior/pull/4428)
- Merge child agents into agent teams, and define when a child is done by @dcramer with @sentry-junior in [#4423](https://github.com/getsentry/junior/pull/4423)
- Check Guardian hand-offs once and treat the allowed brief as the instruction by @dcramer with @sentry-junior in [#4430](https://github.com/getsentry/junior/pull/4430)
- Add the To-dos design doc by @sentry-junior in [#4431](https://github.com/getsentry/junior/pull/4431)

#### Other

- (policies) Ban rollup tables for read performance by @BYK with @sentry-junior in [#4501](https://github.com/getsentry/junior/pull/4501)

### Internal Changes 🔧

Agents, configuration, history, Space roots, access, invitations, To-dos, event storage, caching, and CI gain unified internal foundations.

#### Agents

- Find conversations with listAgents only by @dcramer with @sentry-junior in [#4505](https://github.com/getsentry/junior/pull/4505)
- Use one status list for every agent by @dcramer with @sentry-junior in [#4440](https://github.com/getsentry/junior/pull/4440)
- Run every Conversation on one worker path by @dcramer with @sentry-junior in [#4451](https://github.com/getsentry/junior/pull/4451)
- Rename Agent invocation leftovers to child agent terms by @dcramer with @sentry-junior in [#4439](https://github.com/getsentry/junior/pull/4439)

#### Config

- Resolve sandbox settings in config by @thomasjiangcy with @sentry-junior in [#4488](https://github.com/getsentry/junior/pull/4488)
- Resolve secrets, sign-in, and web push settings in config by @thomasjiangcy with @sentry-junior in [#4485](https://github.com/getsentry/junior/pull/4485)
- Resolve deployment settings and the base URL in config by @thomasjiangcy with @sentry-junior in [#4481](https://github.com/getsentry/junior/pull/4481)
- Lint process.env reads and add a config test fixture by @thomasjiangcy with @sentry-junior in [#4474](https://github.com/getsentry/junior/pull/4474)
- Install the config that createApp resolves by @thomasjiangcy with @sentry-junior in [#4471](https://github.com/getsentry/junior/pull/4471)
- Call loadConfig directly in chat config tests by @thomasjiangcy with @sentry-junior in [#4466](https://github.com/getsentry/junior/pull/4466)
- Add loadConfig with a zod config schema by @thomasjiangcy with @sentry-junior in [#4448](https://github.com/getsentry/junior/pull/4448)

#### Core

- Store agent history with core's own encoding by @thomasjiangcy with @sentry-junior in [#4486](https://github.com/getsentry/junior/pull/4486)
- Move agent history item schemas and the event lock into core by @thomasjiangcy with @sentry-junior in [#4470](https://github.com/getsentry/junior/pull/4470)

#### Dashboard

- Render a Space's Lead like any root by @dcramer with @sentry-junior in [#4510](https://github.com/getsentry/junior/pull/4510)
- Make four flaky Frameshift shots deterministic by @dcramer with @sentry-junior in [#4424](https://github.com/getsentry/junior/pull/4424)

#### Spaces

- Make a Space its Lead root by @dcramer with @sentry-junior in [#4522](https://github.com/getsentry/junior/pull/4522)
- Use core membership and access for a Space's Lead by @dcramer with @sentry-junior in [#4512](https://github.com/getsentry/junior/pull/4512)

#### Todos

- Move the To-do rules into the updateTodos tool by @dcramer with @sentry-junior in [#4449](https://github.com/getsentry/junior/pull/4449)
- Make To-dos a core registration on plugin hooks by @dcramer with @sentry-junior in [#4396](https://github.com/getsentry/junior/pull/4396)

#### Other

- (conversation-events) Share event storage between core and the host by @thomasjiangcy with @sentry-junior in [#4479](https://github.com/getsentry/junior/pull/4479)
- (evals) Check the moved Conversation's Space in the Lead move case by @dcramer with @sentry-junior in [#4422](https://github.com/getsentry/junior/pull/4422)
- (inbox) Name each Inbox item by its subject kind and id by @BYK with @sentry-junior in [#4164](https://github.com/getsentry/junior/pull/4164)
- (lint) Run lint steps in parallel and cut slow check startup by @dcramer with @sentry-junior in [#4465](https://github.com/getsentry/junior/pull/4465)
- (stats) Keep the System stats report for 7 days by @BYK with @sentry-junior in [#4487](https://github.com/getsentry/junior/pull/4487)
- (task-execution) Split final-attempt Turn failure out of conversation-turn by @dcramer with @sentry-junior in [#4432](https://github.com/getsentry/junior/pull/4432)
- Run CI on merge queue runs by @BYK with @sentry-junior in [#4469](https://github.com/getsentry/junior/pull/4469)

## 0.316.0

Junior expands everyday capabilities, improves reliability and guidance, clarifies documentation, and tightens testing and configuration controls for more predictable operation.

### New Features ✨

Agents, conversations, dashboard membership, GitHub inboxes, Spaces, iOS search, and people’s Inbox items gain broader capabilities.

#### Agents

- Merge the root kind into thread by @dcramer with @sentry-junior in [#4377](https://github.com/getsentry/junior/pull/4377)
- Send every child update to the parent by @dcramer with @sentry-junior in [#4289](https://github.com/getsentry/junior/pull/4289)

#### Conversations

- Invite and Leave for private Conversations by @dcramer with @sentry-junior in [#4354](https://github.com/getsentry/junior/pull/4354)
- Store visibility on every Conversation by @dcramer with @sentry-junior in [#4335](https://github.com/getsentry/junior/pull/4335)

#### Dashboard

- Add people with one typeahead picker by @dcramer with @sentry-junior in [#4367](https://github.com/getsentry/junior/pull/4367)
- Tell apart Spaces whose names share a prefix by @dcramer with @sentry-junior in [#4365](https://github.com/getsentry/junior/pull/4365)

#### GitHub

- Say when a PR comment asks the requester a question by @BYK with @sentry-junior in [#4357](https://github.com/getsentry/junior/pull/4357)
- Keep a review ask on ready Junior PRs until the requester answers by @BYK with @sentry-junior in [#4317](https://github.com/getsentry/junior/pull/4317)
- Backfill next actions and ask for reviews on Junior PRs in limbo by @BYK with @sentry-junior in [#4310](https://github.com/getsentry/junior/pull/4310)
- Give each Conversation an hourly Sandbox GraphQL budget by @BYK with @sentry-junior in [#4322](https://github.com/getsentry/junior/pull/4322)
- Ask the requester in the Inbox to review a held draft by @BYK with @sentry-junior in [#4306](https://github.com/getsentry/junior/pull/4306)

#### Spaces

- Mark a Space in the pane while one of its Conversations is open by @dcramer with @sentry-junior in [#4375](https://github.com/getsentry/junior/pull/4375)
- Show a roll-up status on each Space in the pane by @dcramer with @sentry-junior in [#4366](https://github.com/getsentry/junior/pull/4366)
- Edit a Space's name and description in the dashboard by @dcramer with @sentry-junior in [#4372](https://github.com/getsentry/junior/pull/4372)
- Let a person ask Junior to move a Conversation between Spaces by @dcramer with @sentry-junior in [#4282](https://github.com/getsentry/junior/pull/4282)

#### Other

- (ios) Support iPhone Duo by @armcknight with @sentry-junior in [#4174](https://github.com/getsentry/junior/pull/4174)
- (search) Record the nearest meaning candidates on the search span by @BYK with @sentry-junior in [#4302](https://github.com/getsentry/junior/pull/4302)
- (steering) Leave work for a person as an item, not only text by @BYK with @sentry-junior in [#3970](https://github.com/getsentry/junior/pull/3970)

### Bug Fixes 🐛

Dashboard navigation, review handling, image requests, agent guidance, and private-Space exits now behave more reliably.

#### Dashboard

- Remove the versions SSE stream by @BYK with @sentry-junior in [#4381](https://github.com/getsentry/junior/pull/4381)
- Keep the last search match in view when the search clears by @BYK with @sentry-junior in [#4358](https://github.com/getsentry/junior/pull/4358)
- Leave follow on every jump to a row by @sentry-junior in [#4336](https://github.com/getsentry/junior/pull/4336)

#### GitHub

- Handle the requester's comment-only review like a change request by @BYK with @sentry-junior in [#4398](https://github.com/getsentry/junior/pull/4398)
- Sync a PR's next action again after GitHub fails the read by @BYK with @sentry-junior in [#4316](https://github.com/getsentry/junior/pull/4316)

#### Images

- Scale an image down until its lossy data fits by @sentry-junior in [#4389](https://github.com/getsentry/junior/pull/4389)
- Fit every image in a model request to provider limits by @dcramer with @sentry-junior in [#4387](https://github.com/getsentry/junior/pull/4387)

#### Other

- (agents) Stop startAgent text from sending one work item to a Thread by @dcramer with @sentry-junior in [#4363](https://github.com/getsentry/junior/pull/4363)
- (db) Merge the migration leaves from #4377 and #4120 by @dcramer with @sentry-junior in [#4404](https://github.com/getsentry/junior/pull/4404)
- (guardian) Let a Lead start work for a concern a member raises by @dcramer with @sentry-junior in [#4362](https://github.com/getsentry/junior/pull/4362)
- (spaces) Leave a Conversation's page when its private Space is left by @sentry-junior in [#4383](https://github.com/getsentry/junior/pull/4383)

### Documentation 📚

#### Design

- Rewrite Guardian intent for the redesign by @dcramer with @sentry-junior in [#4139](https://github.com/getsentry/junior/pull/4139)
- State that a child agent always reports how a Turn ended by @dcramer with @sentry-junior in [#4385](https://github.com/getsentry/junior/pull/4385)
- Record the 2026-11-25 audit gaps by @dcramer with @sentry-junior in [#4345](https://github.com/getsentry/junior/pull/4345)

### Internal Changes 🔧

Testing becomes more deterministic while configuration, conversation status reads, and migration validation gain stricter controls.

#### Dashboard

- Stop e2e tests from forwarding routes and ignoring route errors by @dcramer with @sentry-junior in [#4382](https://github.com/getsentry/junior/pull/4382)
- Wait out Suspense reveals and lazy chunks before a screenshot by @sentry-junior in [#4364](https://github.com/getsentry/junior/pull/4364)
- Wait for the outline and jump mark in the long transcript shot by @BYK with @sentry-junior in [#4361](https://github.com/getsentry/junior/pull/4361)
- Compare screenshots with the main that was built by @sentry-junior in [#4337](https://github.com/getsentry/junior/pull/4337)
- Wait for the outline to settle before the memory jump shot by @BYK with @sentry-junior in [#4359](https://github.com/getsentry/junior/pull/4359)
- Stop e2e tests from hiding races they cause by @dcramer with @sentry-junior in [#4360](https://github.com/getsentry/junior/pull/4360)

#### Other

- (configuration) Change channel and Space configuration with one tool by @dcramer with @sentry-junior in [#4287](https://github.com/getsentry/junior/pull/4287)
- (conversations) Read status with fewer event scans by @sentry-junior in [#4120](https://github.com/getsentry/junior/pull/4120)
- (migrations) Require a drop or rename to name the release that stopped using it by @BYK with @sentry-junior in [#4371](https://github.com/getsentry/junior/pull/4371)

## 0.315.0

Junior now builds safer platform prompts, expands shared Spaces and integrations, fixes cross-surface failures, clarifies operation and access rules, and updates compatibility and data migrations.

### Breaking Changes 🛠

- (build) Build the system prompt table at build time by @thomasjiangcy with @sentry-junior in [#4171](https://github.com/getsentry/junior/pull/4171)
- (plugin-api) Give systemPrompt hooks a build context by @thomasjiangcy with @sentry-junior in [#4166](https://github.com/getsentry/junior/pull/4166)

### New Features ✨

Agents, dashboard, spaces, GitHub, iOS, plugins, core, search, voice expand; clients must stop sending experimentalUi, migrate Google audiences, and pass Vimeo folders.

#### Agents

- Let a person's Turn in a Thread start child agents by @dcramer with @sentry-junior in [#4278](https://github.com/getsentry/junior/pull/4278)
- Deliver child updates through the starter's Watch by @dcramer with @sentry-junior in [#4271](https://github.com/getsentry/junior/pull/4271)
- Offer a Watch on listAgents entries whose updates do not arrive by @sentry-junior in [#4257](https://github.com/getsentry/junior/pull/4257)
- Make a child's final text its reply by @dcramer with @sentry-junior in [#4180](https://github.com/getsentry/junior/pull/4180)
- Start, find, stop, and archive child agents with one toolset by @dcramer with @sentry-junior in [#4182](https://github.com/getsentry/junior/pull/4182)

#### Core

- Give core Turns per-Turn tools on main's sandbox by @thomasjiangcy with @sentry-junior in [#4323](https://github.com/getsentry/junior/pull/4323)
- Group Turn inputs by the host's group key by @thomasjiangcy with @sentry-junior in [#4318](https://github.com/getsentry/junior/pull/4318)
- Add the core Turn engine, off for every Conversation by @thomasjiangcy with @sentry-junior in [#4297](https://github.com/getsentry/junior/pull/4297)

#### Dashboard

- Fold routine Watch Events in transcripts by @dcramer with @sentry-junior in [#4339](https://github.com/getsentry/junior/pull/4339)
- Push version tokens over SSE behind a flag by @BYK with @sentry-junior in [#4224](https://github.com/getsentry/junior/pull/4224)
- Add Spaces to the dashboard by @dcramer with @sentry-junior in [#4269](https://github.com/getsentry/junior/pull/4269)
- Live Markdown in the composer by @sergical, @dcramer and @BYK with @sentry-junior in [#3797](https://github.com/getsentry/junior/pull/3797)
- Chart spend per person and all spend per merged change on System by @BYK with @sentry-junior in [#4213](https://github.com/getsentry/junior/pull/4213)
- Make the new UI the only dashboard UI by @BYK with @sentry-junior in [#4205](https://github.com/getsentry/junior/pull/4205)
- Show the read-only dock notice in the new UI by @BYK with @sentry-junior in [#4228](https://github.com/getsentry/junior/pull/4228)
- Move pins from the In flight row menu by @BYK with @sentry-junior in [#4226](https://github.com/getsentry/junior/pull/4226)
- Declutter the conversation header and give phones their own layout by @dcramer with @sentry-junior in [#4232](https://github.com/getsentry/junior/pull/4232)
- Show the Conversation To-do list in new UI details by @BYK with @sentry-junior in [#4211](https://github.com/getsentry/junior/pull/4211)
- Show the live GitHub change on Inbox rows and cards by @BYK with @sentry-junior in [#4162](https://github.com/getsentry/junior/pull/4162)
- Show the full reply on a reply notice's Inbox card by @BYK with @sentry-junior in [#4191](https://github.com/getsentry/junior/pull/4191)
- Stack your pull requests by Conversation or Automation by @BYK with @sentry-junior in [#4146](https://github.com/getsentry/junior/pull/4146)

#### GitHub

- Ask to merge a PR that GitHub can merge with no review by @BYK with @sentry-junior in [#4304](https://github.com/getsentry/junior/pull/4304)
- Add pull request snooze events for pushes, fixed conflicts, drafts, reopens, and review requests by @BYK with @sentry-junior in [#4201](https://github.com/getsentry/junior/pull/4201)
- Patch pull request merge state in delayed plugin tasks by @BYK with @sentry-junior in [#4208](https://github.com/getsentry/junior/pull/4208)
- Keep GitHub cards current from webhooks and through outages by @BYK with @sentry-junior in [#4148](https://github.com/getsentry/junior/pull/4148)

#### iOS

- Share the server version and list (ios) commits in each beta by @armcknight with @sentry-junior in [#3929](https://github.com/getsentry/junior/pull/3929)
- Show the iOS changelog in the navigation drawer by @armcknight with @sentry-junior in [#3926](https://github.com/getsentry/junior/pull/3926)
- Start a beta from a pull request label by @armcknight with @sentry-junior in [#4159](https://github.com/getsentry/junior/pull/4159)

#### Plugins

- Use the deployment OIDC token for Google workload identity by @pullepuvinay with @sentry-junior in [#3608](https://github.com/getsentry/junior/pull/3608)
- Add workload identity plugin credentials by @pullepuvinay with @sentry-junior in [#3128](https://github.com/getsentry/junior/pull/3128)
- Retry failed plugin webhook writes with tasks by @BYK with @sentry-junior in [#4109](https://github.com/getsentry/junior/pull/4109)

#### Spaces

- Add private Spaces by @dcramer with @sentry-junior in [#4279](https://github.com/getsentry/junior/pull/4279)
- Let a Space set configuration for its Conversations by @dcramer with @sentry-junior in [#4281](https://github.com/getsentry/junior/pull/4281)
- Put Conversations in a Space by @dcramer with @sentry-junior in [#4264](https://github.com/getsentry/junior/pull/4264)
- Add Spaces and members with a REST API by @dcramer with @sentry-junior in [#4256](https://github.com/getsentry/junior/pull/4256)

#### Vimeo

- Pick the folder per upload and list reachable folders by @dcramer with @sentry-junior in [#4217](https://github.com/getsentry/junior/pull/4217)
- Add a Vimeo plugin package for private uploads by @dcramer with @sentry-junior in [#4150](https://github.com/getsentry/junior/pull/4150)

#### Other

- (conversations) Find related work in Threads by @dcramer with @sentry-junior in [#4249](https://github.com/getsentry/junior/pull/4249)
- (db) Upgrade drizzle-orm and drizzle-kit to 1.0.0-rc.6 by @BYK with @sentry-junior in [#4242](https://github.com/getsentry/junior/pull/4242)
- (identities) Cache Identity reads and linked handle lookups by @BYK with @sentry-junior in [#4196](https://github.com/getsentry/junior/pull/4196)
- (lead) Give each Space one Lead by @dcramer with @sentry-junior in [#4273](https://github.com/getsentry/junior/pull/4273)
- (migrations) Regenerate branch migrations with pnpm db:rebase by @BYK with @sentry-junior in [#4121](https://github.com/getsentry/junior/pull/4121)
- (tts) Make junior-v2 (Achird, intern delivery) the default voice by @dcramer with @sentry-junior in [#4263](https://github.com/getsentry/junior/pull/4263)

### Bug Fixes 🐛

Fixes improve agents, code, dashboard, GitHub, Inbox, iOS, automation, mentions, retries, Slack, and Vimeo; plugin prefetch users must adopt per-URL outcomes.

#### Agents

- Store a child agent's result as context, not the person's instruction by @dcramer with @sentry-junior in [#4069](https://github.com/getsentry/junior/pull/4069)
- Put when to start a child agent back on startAgent by @sentry-junior in [#4266](https://github.com/getsentry/junior/pull/4266)

#### Code

- List PRs that credit you as requester in Code · Mine by @BYK with @sentry-junior in [#4313](https://github.com/getsentry/junior/pull/4313)
- Keep code change search off a per-Conversation scan by @BYK with @sentry-junior in [#4200](https://github.com/getsentry/junior/pull/4200)

#### Dashboard

- Hide the empty last line of highlighted code by @BYK with @sentry-junior in [#4327](https://github.com/getsentry/junior/pull/4327)
- Keep transcript follow through a scroll clamp by @BYK with @sentry-junior in [#4319](https://github.com/getsentry/junior/pull/4319)
- Read the cards of on-screen Inbox rows at once by @BYK with @sentry-junior in [#4258](https://github.com/getsentry/junior/pull/4258)
- Count and sweep the FYIs of pinned Conversations by @BYK with @sentry-junior in [#4253](https://github.com/getsentry/junior/pull/4253)
- Step event details through every event log row by @sentry-junior in [#4252](https://github.com/getsentry/junior/pull/4252)
- Show model-only cost in the Details glance by @dcramer with @sentry-junior in [#4247](https://github.com/getsentry/junior/pull/4247)
- Show pins first in In flight by @BYK with @sentry-junior in [#4239](https://github.com/getsentry/junior/pull/4239)
- Fix flaky dashboard shots, a strip test, and the Frameshift base by @BYK with @sentry-junior in [#4214](https://github.com/getsentry/junior/pull/4214)
- Show copy and link actions under person messages by @sergical with @sentry-junior in [#3899](https://github.com/getsentry/junior/pull/3899)
- Leave links on Inbox cards to the browser's menu by @BYK with @sentry-junior in [#4202](https://github.com/getsentry/junior/pull/4202)
- Clean up Inbox row layout on phones by @dcramer with @sentry-junior in [#4181](https://github.com/getsentry/junior/pull/4181)

#### GitHub

- Ask the requester when Junior hands a PR decision back by @BYK with @sentry-junior in [#4305](https://github.com/getsentry/junior/pull/4305)
- Follow up the live GitHub cards by @BYK with @sentry-junior in [#4204](https://github.com/getsentry/junior/pull/4204)
- Repair repository names left stale by the lifecycle backfill by @BYK with @sentry-junior in [#4192](https://github.com/getsentry/junior/pull/4192)

#### Inbox

- Push a To-do item to its assignee by @BYK with @sentry-junior in [#4241](https://github.com/getsentry/junior/pull/4241)
- Let anyone who can see a public question answer it by @BYK with @sentry-junior in [#4223](https://github.com/getsentry/junior/pull/4223)
- Keep a no-assignee ask open on a thread reply by @BYK with @sentry-junior in [#4225](https://github.com/getsentry/junior/pull/4225)
- Treat an ask with no assignees as one for Everyone by @BYK with @sentry-junior in [#4207](https://github.com/getsentry/junior/pull/4207)

#### iOS

- Show Home rows by treeState by @armcknight with @sentry-junior in [#4170](https://github.com/getsentry/junior/pull/4170)
- Send the message on Return in the composer by @armcknight with @sentry-junior in [#4137](https://github.com/getsentry/junior/pull/4137)
- Show the Conversation summary and match the dashboard Inbox by @armcknight with @sentry-junior in [#4124](https://github.com/getsentry/junior/pull/4124)

#### Other

- (automations) Tell action review where an automation's messages go by @dcramer with @sentry-junior in [#4240](https://github.com/getsentry/junior/pull/4240)
- (ci) Merge the migration leaves and split ConversationPage by @dcramer with @sentry-junior in [#4333](https://github.com/getsentry/junior/pull/4333)
- (conversations) Add mentioned people to public Conversations and name them by @BYK with @sentry-junior in [#4259](https://github.com/getsentry/junior/pull/4259)
- (evals) Store loaded web inputs as unreplied, like a real Turn by @dcramer with @sentry-junior in [#4175](https://github.com/getsentry/junior/pull/4175)
- (sandbox) Retry transient HTTP errors in snapshot downloads by @BYK with @sentry-junior in [#4250](https://github.com/getsentry/junior/pull/4250)
- (search) Index the events of every Turn that ends by @BYK with @sentry-junior in [#4190](https://github.com/getsentry/junior/pull/4190)
- (slack) Keep text cards and Inbox cards within Slack block limits by @BYK with @sentry-junior in [#4245](https://github.com/getsentry/junior/pull/4245)
- (vimeo) Match the 0.314.0 release version by @dcramer with @sentry-junior in [#4178](https://github.com/getsentry/junior/pull/4178)
- (watches) Put the stop confirmation where the model reads it by @dcramer with @sentry-junior in [#4004](https://github.com/getsentry/junior/pull/4004)

### Documentation 📚

Documentation now defines Spaces, access, agent lifecycle gaps, and a leaner design-document format.

#### Design

- Record the 2026-11-24 audit gaps by @dcramer and @BYK with @sentry-junior in [#4218](https://github.com/getsentry/junior/pull/4218)
- Fix a Space's visibility at creation by @dcramer with @sentry-junior in [#4291](https://github.com/getsentry/junior/pull/4291)
- Remove the closed Spaces gaps by @dcramer with @sentry-junior in [#4286](https://github.com/getsentry/junior/pull/4286)
- Keep members' private work out of a Space's Lead by @dcramer with @sentry-junior in [#4255](https://github.com/getsentry/junior/pull/4255)
- Name startAgent and drop the gaps that #4182 closed by @sentry-junior in [#4251](https://github.com/getsentry/junior/pull/4251)
- Add Spaces and retire the per-person Lead by @dcramer with @sentry-junior in [#4233](https://github.com/getsentry/junior/pull/4233)
- Remove the required Entry points section by @sentry-junior in [#4235](https://github.com/getsentry/junior/pull/4235)

### Internal Changes 🔧

Agent compatibility, Conversation status, dashboard behavior, dependencies, iOS workflows, rendering, and operational tooling receive targeted updates.

#### Agents

- Read the parent edge for top-level checks by @dcramer with @sentry-junior in [#4292](https://github.com/getsentry/junior/pull/4292)
- Remove agent update aliases by @dcramer with @sentry-junior in [#4290](https://github.com/getsentry/junior/pull/4290)

#### Conversations

- Replace leftover Brief wording with the Conversation summary by @dcramer with @sentry-junior in [#4220](https://github.com/getsentry/junior/pull/4220)
- Stop reading legacy Briefs by @dcramer with @sentry-junior in [#4229](https://github.com/getsentry/junior/pull/4229)

#### Dashboard

- Remove header chrome that the classic shell removal left unused by @sentry-junior in [#4346](https://github.com/getsentry/junior/pull/4346)
- Wait for the Move to Space search to take focus by @BYK with @sentry-junior in [#4330](https://github.com/getsentry/junior/pull/4330)
- Fix the /api/versions ECONNRESET and split the slow Inbox shot test by @BYK with @sentry-junior in [#4265](https://github.com/getsentry/junior/pull/4265)
- Shoot the memory list after the jump mark ends by @BYK with @sentry-junior in [#4315](https://github.com/getsentry/junior/pull/4315)
- Fix the clock in the held repository Conversations shot by @sentry-junior in [#4261](https://github.com/getsentry/junior/pull/4261)
- Read each link card once, for Inbox rows near the screen by @BYK with @sentry-junior in [#4230](https://github.com/getsentry/junior/pull/4230)
- Read the clipboard through a named E2E helper by @BYK with @sentry-junior in [#4219](https://github.com/getsentry/junior/pull/4219)
- Wait for highlighted code before opening the event log by @BYK with @sentry-junior in [#4199](https://github.com/getsentry/junior/pull/4199)
- Take each screenshot only after the page goes still by @dcramer with @sentry-junior in [#4117](https://github.com/getsentry/junior/pull/4117)

#### Deps

- Upgrade @slack/types to 3.3.0 by @joshuarli in [#3876](https://github.com/getsentry/junior/pull/3876)
- Bump Sentry JS SDKs to 11.16.0 by @mydea with @sentry-junior in [#4185](https://github.com/getsentry/junior/pull/4185)

#### iOS

- Gate merges on the iOS jobs by @armcknight with @sentry-junior in [#4237](https://github.com/getsentry/junior/pull/4237)
- Build and upload with Xcode 27 by @armcknight with @sentry-junior in [#4221](https://github.com/getsentry/junior/pull/4221)

#### Rendering

- Point the inbox card entry at its new path by @BYK with @sentry-junior in [#4311](https://github.com/getsentry/junior/pull/4311)
- Check that reply constructs render on every surface by @BYK with @sentry-junior in [#4243](https://github.com/getsentry/junior/pull/4243)

#### Other

- (cli) Read the local chat state adapter from the env by @dcramer with @sentry-junior in [#4160](https://github.com/getsentry/junior/pull/4160)
- (db) Get migrations ready for Drizzle v1 by @BYK with @sentry-junior in [#4129](https://github.com/getsentry/junior/pull/4129)
- (evals) Split the watch evals into three files by feature by @dcramer with @sentry-junior in [#4238](https://github.com/getsentry/junior/pull/4238)
- (github) Read pull request lifecycle from core code changes by @BYK with @sentry-junior in [#4147](https://github.com/getsentry/junior/pull/4147)
- (people) Serve a stale People list while it refreshes by @BYK with @sentry-junior in [#4203](https://github.com/getsentry/junior/pull/4203)
- (plugins) Read the newest History replacement with one query by @BYK with @sentry-junior in [#4231](https://github.com/getsentry/junior/pull/4231)
- (release) Run Craft from its v3 tag by @armcknight and @BYK with @sentry-junior in [#4165](https://github.com/getsentry/junior/pull/4165)
- (review) Collapse Drizzle v1 migration snapshots in PR diffs by @BYK with @sentry-junior in [#4326](https://github.com/getsentry/junior/pull/4326)
- (telemetry) Simplify manual gen_ai span attributes by @mydea with @sentry-junior in [#4187](https://github.com/getsentry/junior/pull/4187)
- (todos) Settle child To-dos from what the parent received by @dcramer with @sentry-junior in [#4040](https://github.com/getsentry/junior/pull/4040)
- (versions) Read the feed token from stored versions by @BYK with @sentry-junior in [#4206](https://github.com/getsentry/junior/pull/4206)

## 0.314.0

Junior unifies child conversations, expands workflows, clarifies outcomes, and modernizes links, queues, storage, documentation, and provider integrations.

### Breaking Changes 🛠

- (agents) Remove the legacy Agent invocation path by @dcramer with @sentry-junior in [#4043](https://github.com/getsentry/junior/pull/4043)
- (queue) Keep queue topic routes in one table by @thomasjiangcy with @sentry-junior in [#4083](https://github.com/getsentry/junior/pull/4083)

### New Features ✨

Users gain broader search, richer Inbox and notification workflows, expanded iOS and plugin capabilities, safer agent updates, and local queue development.

#### Dashboard

- Open Code on your pull requests by @BYK with @sentry-junior in [#4115](https://github.com/getsentry/junior/pull/4115)
- Search To-dos through /api/search by @BYK with @sentry-junior in [#4113](https://github.com/getsentry/junior/pull/4113)
- Mention memories in the composer by @BYK with @sentry-junior in [#4099](https://github.com/getsentry/junior/pull/4099)
- Search Inbox items, Automations, and memories through /api/search by @BYK with @sentry-junior in [#4106](https://github.com/getsentry/junior/pull/4106)
- Mark the list that opened a Conversation in a muted style by @BYK with @sentry-junior in [#4048](https://github.com/getsentry/junior/pull/4048)
- Rename a Conversation from its title by @BYK with @sentry-junior in [#4046](https://github.com/getsentry/junior/pull/4046)

#### Ios

- Suggest Sentry's Junior on Sign in by @armcknight with @sentry-junior in [#4161](https://github.com/getsentry/junior/pull/4161)
- Open more than one window on iPad by @armcknight with @sentry-junior in [#3920](https://github.com/getsentry/junior/pull/3920)
- Rename a conversation by @BYK with @sentry-junior in [#4044](https://github.com/getsentry/junior/pull/4044)

#### Mcp

- Make the iOS app a built-in OAuth client by @armcknight and @claude with @sentry-junior in [#3879](https://github.com/getsentry/junior/pull/3879)
- Add a renameConversation tool by @BYK with @sentry-junior in [#4042](https://github.com/getsentry/junior/pull/4042)

#### Notifications

- Push after an unseen Slack card by @BYK with @sentry-junior in [#4101](https://github.com/getsentry/junior/pull/4101)
- Push when a snooze wakes by @BYK with @sentry-junior in [#4098](https://github.com/getsentry/junior/pull/4098)
- Turn dashboard replies into notices for the starter by @BYK with @sentry-junior in [#4051](https://github.com/getsentry/junior/pull/4051)
- Push Inbox items to their assignees by @BYK with @sentry-junior in [#4047](https://github.com/getsentry/junior/pull/4047)

#### Plugins

- Let OAuth plugins use a service account by @dcramer with @sentry-junior in [#4143](https://github.com/getsentry/junior/pull/4143)
- Apply annotation and Inbox item changes in one write by @BYK with @sentry-junior in [#4096](https://github.com/getsentry/junior/pull/4096)

#### Queue

- Use the local Vercel Queues server by default in dev by @sentry-junior in [#4091](https://github.com/getsentry/junior/pull/4091)
- Add a local Vercel Queues API server for dev and tests by @thomasjiangcy with @sentry-junior in [#4086](https://github.com/getsentry/junior/pull/4086)

#### Other

- (agents) Send one agent update to parents and Conversation Watches by @dcramer with @sentry-junior in [#4082](https://github.com/getsentry/junior/pull/4082)
- (ci) Fail when a table copies GitHub state by @BYK with @sentry-junior in [#4128](https://github.com/getsentry/junior/pull/4128)
- (db) Repair money written in old units during the micro-USD rollout by @BYK with @sentry-junior in [#4041](https://github.com/getsentry/junior/pull/4041)
- (inbox) Show To-dos for you in the Inbox by @BYK with @sentry-junior in [#3969](https://github.com/getsentry/junior/pull/3969)
- (memory) Match half-typed words and cache query embeddings in Cmd+K search by @BYK with @sentry-junior in [#4119](https://github.com/getsentry/junior/pull/4119)

### Bug Fixes 🐛

Junior clarifies agent outcomes, routing, GitHub processing, refresh behavior, and tool-result links while improving validation and performance.

#### Agents

- Report every child Turn's result to its parent by @dcramer with @sentry-junior in [#4062](https://github.com/getsentry/junior/pull/4062)
- List a child whose last Turn failed as failed by @sentry-junior in [#4057](https://github.com/getsentry/junior/pull/4057)
- Record child reply and blocked outcomes and label parent input by @sentry-junior in [#4059](https://github.com/getsentry/junior/pull/4059)

#### Conversations

- Stop rewriting input Messages that did not change by @dcramer with @sentry-junior in [#4127](https://github.com/getsentry/junior/pull/4127)
- Build the metadata prompt in linear time by @sentry-junior in [#3829](https://github.com/getsentry/junior/pull/3829)

#### Dashboard

- Make the Lead home in the new UI and move the Inbox to /inbox by @dcramer with @sentry-junior in [#4125](https://github.com/getsentry/junior/pull/4125)
- Show one ask row per Inbox item in the transcript by @BYK with @sentry-junior in [#4134](https://github.com/getsentry/junior/pull/4134)
- Show thinking as soon as a message is sent by @szokeasaurusrex with @sentry-junior in [#3863](https://github.com/getsentry/junior/pull/3863)
- Open the Conversation menu from In flight, and only from an open card's title by @BYK with @sentry-junior in [#4089](https://github.com/getsentry/junior/pull/4089)

#### Github

- Keep the cause in the reconcile failure log by @sentry-junior in [#4126](https://github.com/getsentry/junior/pull/4126)
- Surface GraphQL errors and keep the cause in plugin error logs by @BYK with @sentry-junior in [#4122](https://github.com/getsentry/junior/pull/4122)
- Retry the outcome when the owner lookup fails by @BYK with @sentry-junior in [#4102](https://github.com/getsentry/junior/pull/4102)
- Ask for a review again only when every comment of the change request is marked by @BYK with @sentry-junior in [#3958](https://github.com/getsentry/junior/pull/3958)
- Stop repair hints for runtime ids and non-404 repo lookups by @dcramer with @sentry-junior in [#4060](https://github.com/getsentry/junior/pull/4060)

#### Lead

- Read the Lead again only for transcript events it has not seen by @dcramer with @sentry-junior in [#4068](https://github.com/getsentry/junior/pull/4068)
- Declare the Lead's main tools as direct by @dcramer with @sentry-junior in [#4012](https://github.com/getsentry/junior/pull/4012)

#### Tools

- Link conversations to the dashboard and name every object link url by @dcramer with @sentry-junior in [#4078](https://github.com/getsentry/junior/pull/4078)
- Name the fix in model-facing tool error messages by @dcramer with @sentry-junior in [#4058](https://github.com/getsentry/junior/pull/4058)

#### Other

- (cli) Move the role's jit_above_cost down as well as up by @BYK with @sentry-junior in [#4103](https://github.com/getsentry/junior/pull/4103)
- (inbox) Reject reserved dedupe key prefixes in the add tool's input schema by @BYK with @sentry-junior in [#4088](https://github.com/getsentry/junior/pull/4088)
- (ios) Rename prompt and open conversation follow-ups by @BYK with @sentry-junior in [#4087](https://github.com/getsentry/junior/pull/4087)
- (notifications) Read Markdown with a parser for previews, and ban regex Markdown by @BYK with @sentry-junior in [#4090](https://github.com/getsentry/junior/pull/4090)
- (telemetry) Drop duplicate pi-ai gen_ai.chat spans by @MathurAditya724 with @sentry-junior in [#3828](https://github.com/getsentry/junior/pull/3828)

### Documentation 📚

Documentation clarifies Lead monitoring, agent coordination, Google access rules, tool policies, and child-agent noReply behavior.

#### Design

- Have the Lead watch the Conversations it starts by @dcramer with @sentry-junior in [#4141](https://github.com/getsentry/junior/pull/4141)
- Add agent teams design by @dcramer with @sentry-junior in [#4076](https://github.com/getsentry/junior/pull/4076)
- Let Google reads cover files shared with everyone by @dcramer with @sentry-junior in [#4116](https://github.com/getsentry/junior/pull/4116)
- Fold attention into AGENTS.md, GitHub, and Inbox, and record the 2026-11-23 audit gaps by @dcramer with @sentry-junior in [#4112](https://github.com/getsentry/junior/pull/4112)
- Add the Lead design doc by @dcramer with @sentry-junior in [#4107](https://github.com/getsentry/junior/pull/4107)
- Replace tool and prompt policies with design intent, checks, and a build-tools skill by @dcramer with @sentry-junior in [#4050](https://github.com/getsentry/junior/pull/4050)

#### Other

- (agents) Widen the noReply note text and record the Watch expiry gap by @sentry-junior in [#4080](https://github.com/getsentry/junior/pull/4080)

### Internal Changes 🔧

Internal updates simplify provider-neutral links, Markdown reuse, queue configuration, database storage, testing, and GitHub state handling.

#### Agents

- Drop the retired Agent invocation name from limit text and comments by @sentry-junior in [#4111](https://github.com/getsentry/junior/pull/4111)
- Expect a failed Thread to list as failed by @dcramer with @sentry-junior in [#4070](https://github.com/getsentry/junior/pull/4070)

#### Dashboard

- Drop the old Pull requests redirects by @BYK with @sentry-junior in [#4136](https://github.com/getsentry/junior/pull/4136)
- Let a dashboard e2e test that passes on retry pass the run by @dcramer with @sentry-junior in [#4075](https://github.com/getsentry/junior/pull/4075)
- Wait for open requests to end before the e2e open-request check by @dcramer with @sentry-junior in [#4073](https://github.com/getsentry/junior/pull/4073)
- Scroll back up with the wheel in the section-in-view journey by @dcramer with @sentry-junior in [#4063](https://github.com/getsentry/junior/pull/4063)
- Wait for the outline read after In flight opens a Conversation by @sentry-junior in [#4066](https://github.com/getsentry/junior/pull/4066)
- Wait for the read position that the restore's menu click saves by @dcramer with @sentry-junior in [#4064](https://github.com/getsentry/junior/pull/4064)
- Exempt the Lead refresh and wait for the palette's Automations by @dcramer with @sentry-junior in [#4061](https://github.com/getsentry/junior/pull/4061)
- Read push notifications only after Chrome displays them by @sentry-junior in [#4056](https://github.com/getsentry/junior/pull/4056)
- Wait for the outline to show its active item before the far jump by @sentry-junior in [#4049](https://github.com/getsentry/junior/pull/4049)
- Fail e2e tests that end with a request open by @dcramer with @sentry-junior in [#4018](https://github.com/getsentry/junior/pull/4018)

#### Db

- Drop the legacy archive columns by @dcramer with @sentry-junior in [#4071](https://github.com/getsentry/junior/pull/4071)
- Raise the app role's jit_above_cost by @BYK with @sentry-junior in [#3785](https://github.com/getsentry/junior/pull/3785)

#### Github

- Drop the issue projection and read close targets from the footer by @BYK with @sentry-junior in [#4132](https://github.com/getsentry/junior/pull/4132)
- Drop the write-only pull request issue links by @BYK with @sentry-junior in [#4130](https://github.com/getsentry/junior/pull/4130)

#### Other

- (ci) Split the GitHub state exceptions from the cleanup baseline by @BYK with @sentry-junior in [#4142](https://github.com/getsentry/junior/pull/4142)
- (code) Derive code change links instead of storing them by @BYK with @sentry-junior in [#4133](https://github.com/getsentry/junior/pull/4133)
- (conversations) Fix the subtree walk's cost estimate by @BYK with @sentry-junior in [#3838](https://github.com/getsentry/junior/pull/3838)
- (evals) Run Redis for classifier evals by @mydea with @sentry-junior in [#3855](https://github.com/getsentry/junior/pull/3855)
- (ios) Upload a TestFlight build when apps/ios changes on main by @armcknight with @sentry-junior in [#4149](https://github.com/getsentry/junior/pull/4149)
- (markdown) Share Markdown helpers in the plugin API by @BYK with @sentry-junior in [#4093](https://github.com/getsentry/junior/pull/4093)
- (people) Plan the profile totals for one person by @BYK with @sentry-junior in [#4105](https://github.com/getsentry/junior/pull/4105)
- (queue) Remove the BullMQ queue provider by @thomasjiangcy with @sentry-junior in [#4094](https://github.com/getsentry/junior/pull/4094)
- (review) Collapse Drizzle migration metadata in PR diffs by @BYK with @sentry-junior in [#4118](https://github.com/getsentry/junior/pull/4118)
- (search) Read event text only for the page of events to embed by @MathurAditya724 with @sentry-junior in [#3830](https://github.com/getsentry/junior/pull/3830)
- (skills) Drop the inputs table from design-automation-skill by @dcramer with @sentry-junior in [#4114](https://github.com/getsentry/junior/pull/4114)

## 0.313.0

Junior removes legacy brief handling, improves inbox and dashboard use, clarifies guidance, and strengthens testing and feed efficiency, requiring coordinated deployment and rollback care.

### Breaking Changes 🛠

- (conversations) Remove legacy Brief embedding and queue compatibility by @dcramer with @sentry-junior in [#3999](https://github.com/getsentry/junior/pull/3999)

### New Features ✨

Inbox adds filters and navigation; new children use Conversations, existing invocation children retain theirs; before rollback past 0.302.0, drain parent messages.

#### Dashboard

- Filter the Inbox by ask type and pins by @BYK with @sentry-junior in [#3966](https://github.com/getsentry/junior/pull/3966)
- Style skill references in the composer by @dcramer with @sentry-junior in [#4037](https://github.com/getsentry/junior/pull/4037)
- Link skill references in user messages by @dcramer with @sentry-junior in [#3714](https://github.com/getsentry/junior/pull/3714)
- Show the Lead in nav in both UIs and on mobile by @dcramer with @sentry-junior in [#4011](https://github.com/getsentry/junior/pull/4011)

#### Other

- (agents) Spawn and message child agents without Agent invocations by @dcramer with @sentry-junior in [#3435](https://github.com/getsentry/junior/pull/3435)
- (api) Cap Threads and waiting rows in the conversation feed by @BYK with @sentry-junior in [#4038](https://github.com/getsentry/junior/pull/4038)
- (conversations) Auto-archive stopped trees and keep one archive writer by @sentry-junior in [#4008](https://github.com/getsentry/junior/pull/4008)
- (inbox) Compact Snooze menu with Custom… last by @BYK with @sentry-junior in [#4035](https://github.com/getsentry/junior/pull/4035)

### Bug Fixes 🐛

Dashboard accessibility and search improve; tool, child-run, event, GitHub, Slack, Todo, and Explore behaviors become more actionable.

#### Dashboard

- Stop CSS motion under reduced motion and run e2e with it by @dcramer with @sentry-junior in [#4026](https://github.com/getsentry/junior/pull/4026)
- Highlight search matches in linked skill references by @sentry-junior in [#4034](https://github.com/getsentry/junior/pull/4034)

#### Other

- (agent) Name the next call when a direct call misses the tool list by @dcramer with @sentry-junior in [#4013](https://github.com/getsentry/junior/pull/4013)
- (agents) Keep a child's stop and failure on its run and dashboard markers by @sentry-junior in [#4036](https://github.com/getsentry/junior/pull/4036)
- (events) Say that searchEventTypes lists the events watches and event automations use by @sentry-junior in [#4003](https://github.com/getsentry/junior/pull/4003)
- (github) Skip review requests for people who already reviewed a draft by @dcramer with @sentry-junior in [#4033](https://github.com/getsentry/junior/pull/4033)
- (prompt) Keep Slack replies short by default by @dcramer with @sentry-junior in [#3730](https://github.com/getsentry/junior/pull/3730)
- (slack) Use a text primary column when creating todo lists by @mjq with @sentry-junior in [#3692](https://github.com/getsentry/junior/pull/3692)
- (subagents) Stop framing an explore child's job as a report by @dcramer with @sentry-junior in [#4024](https://github.com/getsentry/junior/pull/4024)

### Documentation 📚

- (design) Record gaps and cuts from the 2026-11-22 audit by @dcramer with @sentry-junior in [#4023](https://github.com/getsentry/junior/pull/4023)

### Internal Changes 🔧

Testing strengthens flaky-run checks and delegated-work coverage; conversation feeds shrink payloads while retaining details, and stale dashboard references are removed.

#### Dashboard

- Fail the e2e run on a flaky test by @dcramer with @sentry-junior in [#4031](https://github.com/getsentry/junior/pull/4031)
- Keep E2E spec bodies to user actions and visible assertions by @dcramer with @sentry-junior in [#4025](https://github.com/getsentry/junior/pull/4025)
- Fix the event log e2e flake and upload traces of flaky tests by @dcramer with @sentry-junior in [#4029](https://github.com/getsentry/junior/pull/4029)
- Click the sidebar row in the archive e2e by @sentry-junior in [#4009](https://github.com/getsentry/junior/pull/4009)

#### Evals

- Check the delegated result for a fact from thread history by @dcramer with @sentry-junior in [#4030](https://github.com/getsentry/junior/pull/4030)
- Force the child agent block with an injected Guardian ask by @dcramer with @sentry-junior in [#4032](https://github.com/getsentry/junior/pull/4032)

#### Other

- (api) Send only annotation chips in the conversation feed by @BYK with @sentry-junior in [#4039](https://github.com/getsentry/junior/pull/4039)
- (cleanup) Drop stale ComposerQuestion and loadProjection references by @sentry-junior in [#4021](https://github.com/getsentry/junior/pull/4021)

## 0.312.0

Junior expands everyday work across conversations, slides, inboxes, tasks, and automation, strengthens operations and testing, clarifies limits, and requires careful upgrade sequencing.

### New Features ✨

Adds Leads, resilient Conversations, Slides, Inbox, To-dos, and automation capabilities; upgrading requires removing briefs configuration, while userLookup provider selection is optional.

#### Conversations

- Accept the lead Conversation kind by @dcramer with @sentry-junior in [#3735](https://github.com/getsentry/junior/pull/3735)
- Hold automated input only while a Conversation is stopped by @dcramer with @sentry-junior in [#3962](https://github.com/getsentry/junior/pull/3962)
- Show related open conversations on a first Turn by @dcramer with @sentry-junior in [#4002](https://github.com/getsentry/junior/pull/4002)
- Store Conversation metadata in core by @dcramer with @sentry-junior in [#3486](https://github.com/getsentry/junior/pull/3486)

#### Dashboard

- Make the Lead the dashboard home by @dcramer with @sentry-junior in [#3741](https://github.com/getsentry/junior/pull/3741)
- Hold read events by seq and link to transcript rows by @BYK with @sentry-junior in [#3974](https://github.com/getsentry/junior/pull/3974)
- Steer the running Turn with a dashboard message by @dcramer with @sentry-junior in [#3907](https://github.com/getsentry/junior/pull/3907)
- Measure catch-up offers and readers by @BYK with @sentry-junior in [#3963](https://github.com/getsentry/junior/pull/3963)
- Show questions as cards in the transcript by @BYK with @sentry-junior in [#3933](https://github.com/getsentry/junior/pull/3933)

#### Google

- Insert sandbox images in Google Slides edits by @dcramer with @sentry-junior in [#3845](https://github.com/getsentry/junior/pull/3845)
- Create Google Slides presentations by @dcramer with @sentry-junior in [#3980](https://github.com/getsentry/junior/pull/3980)

#### Inbox

- Snooze question cards, with Someday for shared items by @BYK with @sentry-junior in [#3964](https://github.com/getsentry/junior/pull/3964)
- Show why a snoozed item woke by @BYK with @sentry-junior in [#3968](https://github.com/getsentry/junior/pull/3968)
- End Inbox row actions with the main action by @BYK with @sentry-junior in [#3961](https://github.com/getsentry/junior/pull/3961)
- Lead pull request rows with the title and open the PR first by @BYK with @sentry-junior in [#3941](https://github.com/getsentry/junior/pull/3941)

#### Lead

- Let a Lead watch the Conversations that it may read by @dcramer with @sentry-junior in [#3745](https://github.com/getsentry/junior/pull/3745)
- Give the Lead its own prompt, tools, and startConversation by @dcramer with @sentry-junior in [#3737](https://github.com/getsentry/junior/pull/3737)

#### Todos

- Close a child agent's To-dos when it finishes by @sentry-junior in [#3935](https://github.com/getsentry/junior/pull/3935)
- Replace the Plan with To-dos by @BYK with @sentry-junior in [#3824](https://github.com/getsentry/junior/pull/3824)

#### Other

- (automations) Add design-automation-skill and steer skill-mode automations by @dcramer with @sentry-junior in [#3989](https://github.com/getsentry/junior/pull/3989)
- (cache-warming) Warm longer while waiting on a child agent by @BYK with @sentry-junior in [#3901](https://github.com/getsentry/junior/pull/3901)
- (ci) Report the always-on prompt tokens as a check by @dcramer with @sentry-junior in [#3942](https://github.com/getsentry/junior/pull/3942)
- (github) Let createPullRequest name the assignees by @dcramer with @sentry-junior in [#3813](https://github.com/getsentry/junior/pull/3813)
- (identities) Let userLookup search every identity provider by @dcramer with @sentry-junior in [#3959](https://github.com/getsentry/junior/pull/3959)

### Bug Fixes 🐛

Improves automation, caching, search, sandboxing, telemetry, and errors; named destinations require Junior’s membership, and Guardian queries must use the renamed field.

#### Automations

- Say that reply posts an Automation run to its destination by @dcramer with @sentry-junior in [#3992](https://github.com/getsentry/junior/pull/3992)
- Name every task field problem in one rejection by @sentry-junior in [#3994](https://github.com/getsentry/junior/pull/3994)
- Deliver only to channels Junior is already in by @dcramer with @sentry-junior in [#3944](https://github.com/getsentry/junior/pull/3944)

#### Cache Warming

- Compact on idle when the request snapshot is too large to store by @BYK with @sentry-junior in [#3921](https://github.com/getsentry/junior/pull/3921)
- Follow-ups to compaction on idle by @BYK with @sentry-junior in [#3917](https://github.com/getsentry/junior/pull/3917)

#### Dashboard

- Keep the Conversations list layout steady after mount by @sentry-junior in [#4001](https://github.com/getsentry/junior/pull/4001)
- Stop event links past the last event from reading forever by @sentry-junior in [#3988](https://github.com/getsentry/junior/pull/3988)
- Show public dashboard conversations as one Dashboard location by @BYK with @sentry-junior in [#3986](https://github.com/getsentry/junior/pull/3986)
- Let a scroll right after a bottom pin pause follow by @dcramer with @sentry-junior in [#3979](https://github.com/getsentry/junior/pull/3979)
- Open transcript links in the same tab by @dcramer with @sentry-junior in [#3922](https://github.com/getsentry/junior/pull/3922)

#### Guardian

- Record proposal size and abort source on the review span by @dcramer with @sentry-junior in [#3987](https://github.com/getsentry/junior/pull/3987)
- Record the fired rule and an unscrubbed user authorization level by @dcramer with @sentry-junior in [#3950](https://github.com/getsentry/junior/pull/3950)

#### Mcp

- Name the configured providers in searchMcpTools by @sentry-junior in [#3985](https://github.com/getsentry/junior/pull/3985)
- Register API operation tools from the tools directory by @dcramer with @sentry-junior in [#3931](https://github.com/getsentry/junior/pull/3931)

#### Sandbox

- Report a replaced sandbox session and rotate old sessions by @dcramer with @sentry-junior in [#3710](https://github.com/getsentry/junior/pull/3710)
- Wait for the Vercel guest CA refresh before returning a session by @dcramer with @sentry-junior in [#3972](https://github.com/getsentry/junior/pull/3972)

#### Search

- Bound the event search backfill scan by @BYK with @sentry-junior in [#3956](https://github.com/getsentry/junior/pull/3956)
- Match Annotations in conversation search by @dcramer with @sentry-junior in [#3431](https://github.com/getsentry/junior/pull/3431)

#### Sentry

- Send every error event whose id a failed turn shows by @dcramer with @sentry-junior in [#3826](https://github.com/getsentry/junior/pull/3826)
- Publish metric monitor firings sent as issue alerts by @dcramer with @sentry-junior in [#3982](https://github.com/getsentry/junior/pull/3982)

#### Other

- (agent) Decide Turn membership by event seq by @dcramer with @sentry-junior in [#3705](https://github.com/getsentry/junior/pull/3705)
- (chat) Name the upstream provider when a model call fails a turn by @dcramer with @sentry-junior in [#3825](https://github.com/getsentry/junior/pull/3825)
- (github) Ask again when a merge conflict item closed without a Dismiss by @sentry-junior in [#3916](https://github.com/getsentry/junior/pull/3916)
- (images) Describe imageGenerate by what it edits and returns by @dcramer with @sentry-junior in [#3993](https://github.com/getsentry/junior/pull/3993)
- (inbox) Repair agent items that use the reserved automation: key by @sentry-junior in [#3998](https://github.com/getsentry/junior/pull/3998)
- (subagents) Tell the parent when a replying child still works by @dcramer with @sentry-junior in [#3983](https://github.com/getsentry/junior/pull/3983)
- (system) Type the warmup cost field in the cache health read by @BYK with @sentry-junior in [#3955](https://github.com/getsentry/junior/pull/3955)
- (tools) Name the next call in executeTool's unknown tool error by @dcramer with @sentry-junior in [#3915](https://github.com/getsentry/junior/pull/3915)

### Documentation 📚

#### Design

- Remove off-topic design doc rules, and require confirmation for design doc changes by @dcramer with @sentry-junior in [#3951](https://github.com/getsentry/junior/pull/3951)
- Record gaps and cuts from the 2026-11-21 audit by @dcramer with @sentry-junior in [#3940](https://github.com/getsentry/junior/pull/3940)

### Internal Changes 🔧

Updates testing, evaluations, GitHub, Inbox, linting, tools, and conversations; deploy new GitHub code before 0017, while review\_items:read remains an MCP alias.

#### Dashboard

- Hover person cards after the transcript settles by @dcramer with @sentry-junior in [#3984](https://github.com/getsentry/junior/pull/3984)
- Paste and pick mentions like a person in composer e2e by @dcramer with @sentry-junior in [#3976](https://github.com/getsentry/junior/pull/3976)
- Pick snooze Events from the list that opened by @BYK with @sentry-junior in [#3928](https://github.com/getsentry/junior/pull/3928)
- Revalidate spend, the Inbox list, and Conversation memories by @BYK with @sentry-junior in [#3960](https://github.com/getsentry/junior/pull/3960)
- Read the versions poll's Conversation tokens in one grouped pass by @BYK with @sentry-junior in [#3954](https://github.com/getsentry/junior/pull/3954)
- Pick e2e options through pickOption by @dcramer with @sentry-junior in [#3925](https://github.com/getsentry/junior/pull/3925)

#### Evals

- Ask the loaded-reply fork what was picked, not the live color by @sentry-junior in [#4005](https://github.com/getsentry/junior/pull/4005)
- Ask for a DM by name in the direct reminder case by @dcramer with @sentry-junior in [#3997](https://github.com/getsentry/junior/pull/3997)
- Expect dashboard messages to steer the running Turn by @dcramer with @sentry-junior in [#3990](https://github.com/getsentry/junior/pull/3990)
- Read the MCP auth intent from the call that connected by @sentry-junior in [#3978](https://github.com/getsentry/junior/pull/3978)
- Serve the draft commits and GitHub status that integration webhooks read by @dcramer with @sentry-junior in [#3975](https://github.com/getsentry/junior/pull/3975)

#### Github

- Stop copying draft and terminal times of Junior pull requests by @BYK with @sentry-junior in [#3911](https://github.com/getsentry/junior/pull/3911)
- Revalidate webhook reads with ETags and reuse installation tokens by @BYK with @sentry-junior in [#3919](https://github.com/getsentry/junior/pull/3919)

#### Inbox

- Rename Review item to Inbox item by @BYK with @sentry-junior in [#3936](https://github.com/getsentry/junior/pull/3936)
- Wait for the Event options to close before the next pick by @dcramer with @sentry-junior in [#3918](https://github.com/getsentry/junior/pull/3918)

#### Lint

- Use p-limit in the check runner by @BYK with @sentry-junior in [#3977](https://github.com/getsentry/junior/pull/3977)
- Discover repo checks from scripts/ and read files async by @BYK with @sentry-junior in [#3973](https://github.com/getsentry/junior/pull/3973)
- Run the repo check scripts from one runner by @sentry-junior in [#3952](https://github.com/getsentry/junior/pull/3952)
- Fail when a check baseline grows, and pair each rule with its check by @dcramer with @sentry-junior in [#3612](https://github.com/getsentry/junior/pull/3612)

#### Tools

- Define every tool in a tools directory by @dcramer with @sentry-junior in [#3895](https://github.com/getsentry/junior/pull/3895)
- Keep only tools in tools directories by @dcramer with @sentry-junior in [#3894](https://github.com/getsentry/junior/pull/3894)

#### Other

- (api) Serve shared Conversation operations to REST and MCP from one definition by @dcramer with @sentry-junior in [#3912](https://github.com/getsentry/junior/pull/3912)
- (conversations) Read each status fact once and skip idle authorization lookups by @BYK with @sentry-junior in [#3965](https://github.com/getsentry/junior/pull/3965)
- (deps) Move p-limit to the pnpm catalog by @BYK with @sentry-junior in [#3981](https://github.com/getsentry/junior/pull/3981)
- (sql-budget) Add a plan-cost budget for polled API routes by @BYK with @sentry-junior in [#3967](https://github.com/getsentry/junior/pull/3967)
- (watches) Create the event Watch after the timer in the cancel test by @dcramer with @sentry-junior in [#3957](https://github.com/getsentry/junior/pull/3957)

## 0.311.0

Junior expands review, memory, inbox, planning, and integration capabilities while tightening workflows and documentation, requiring targeted client migrations for renamed inputs and identifiers.

### New Features ✨

Junior adds telemetry, cache, conversation, Inbox, dashboard, mobile, Google, memory, search, gateway, planning, plugin, Sentry, Slack, and artifact improvements.

#### Api

- Trace cached report reads and refreshes by @BYK with @sentry-junior in [#3804](https://github.com/getsentry/junior/pull/3804)
- Report field sizes of the conversation feed response by @BYK with @sentry-junior in [#3814](https://github.com/getsentry/junior/pull/3814)

#### Cache Warming

- Compact large idle Conversations instead of warming by @BYK with @sentry-junior in [#3902](https://github.com/getsentry/junior/pull/3902)
- Use the measured warmup cost in the stop rule by @BYK with @sentry-junior in [#3889](https://github.com/getsentry/junior/pull/3889)

#### Conversations

- Show one tree state per Conversation by @BYK with @sentry-junior in [#3672](https://github.com/getsentry/junior/pull/3672)
- Derive one Conversation status by @dcramer and @BYK with @sentry-junior in [#2951](https://github.com/getsentry/junior/pull/2951)

#### Dashboard

- Reference Conversations, Tasks, files, PRs and channels in the composer by @BYK with @sentry-junior in [#3846](https://github.com/getsentry/junior/pull/3846)
- Cancel Watches from the Conversation details by @BYK with @sentry-junior in [#3853](https://github.com/getsentry/junior/pull/3853)
- Snooze Inbox rows on the server by @BYK with @sentry-junior in [#3567](https://github.com/getsentry/junior/pull/3567)
- Mention people with @ in a Lexical composer by @sergical, @dcramer and @BYK with @sentry-junior in [#3760](https://github.com/getsentry/junior/pull/3760)
- Record compressed response size on browser fetch spans by @BYK with @sentry-junior in [#3802](https://github.com/getsentry/junior/pull/3802)
- List every nav page and Send feedback in the command palette by @BYK with @sentry-junior in [#3807](https://github.com/getsentry/junior/pull/3807)
- Open a stack from its header, and give it the Conversation menu by @BYK with @sentry-junior in [#3792](https://github.com/getsentry/junior/pull/3792)
- Show pull request size in the Inbox and on PR cards by @BYK with @sentry-junior in [#3773](https://github.com/getsentry/junior/pull/3773)
- Calm the Inbox: one fact once, fewer borders, clearer sections by @BYK with @sentry-junior in [#3761](https://github.com/getsentry/junior/pull/3761)
- Show a stack's count once, and keep item rows plain by @BYK with @sentry-junior in [#3752](https://github.com/getsentry/junior/pull/3752)
- Show every person reference with a photo and a person card by @BYK with @sentry-junior in [#3625](https://github.com/getsentry/junior/pull/3625)

#### Google

- Learn longer working hours from past meetings by @dcramer with @sentry-junior in [#2252](https://github.com/getsentry/junior/pull/2252)
- Steer Slides edits from the tools by @dcramer with @sentry-junior in [#3743](https://github.com/getsentry/junior/pull/3743)

#### Inbox

- Make Automation alerts Review items with an owner by @BYK with @sentry-junior in [#3856](https://github.com/getsentry/junior/pull/3856)
- Snooze until an Event on a pull request or issue the viewer names by @sentry-junior in [#3877](https://github.com/getsentry/junior/pull/3877)
- Snooze an Inbox item until an Event on its subject by @sentry-junior in [#3851](https://github.com/getsentry/junior/pull/3851)
- Snooze Inbox items per person on the server, with event triggers by @BYK with @sentry-junior in [#3392](https://github.com/getsentry/junior/pull/3392)

#### Ios

- IPad layout by @armcknight with @sentry-junior in [#3892](https://github.com/getsentry/junior/pull/3892)
- Add Log out to the navigation drawer by @armcknight with @sentry-junior in [#3888](https://github.com/getsentry/junior/pull/3888)
- Add a built-in demo mode by @armcknight with @sentry-junior in [#3827](https://github.com/getsentry/junior/pull/3827)

#### Memory

- Move Memory, search, and embeddings into core by @BYK with @sentry-junior in [#3774](https://github.com/getsentry/junior/pull/3774)
- Record retirement signals and keep archived write keys retired by @sentry-junior in [#3770](https://github.com/getsentry/junior/pull/3770)
- Skip recall that the model history already holds by @BYK with @sentry-junior in [#3764](https://github.com/getsentry/junior/pull/3764)
- Restore archived memories by @sentry-junior in [#3759](https://github.com/getsentry/junior/pull/3759)
- Retire memories that a Turn contradicts or replaces by @sentry-junior in [#3758](https://github.com/getsentry/junior/pull/3758)

#### Search

- Record the event kinds and running-Turn share of search results by @BYK with @sentry-junior in [#3756](https://github.com/getsentry/junior/pull/3756)
- Backfill the event search index from the heartbeat by @BYK with @sentry-junior in [#3755](https://github.com/getsentry/junior/pull/3755)

#### Telemetry

- Record AI Gateway routing on gen_ai.chat spans by @BYK with @sentry-junior in [#3754](https://github.com/getsentry/junior/pull/3754)
- Tag spans with the root Conversation and Code change ids by @BYK with @sentry-junior in [#3806](https://github.com/getsentry/junior/pull/3806)
- Record returned rows on pg and Neon query spans by @BYK with @sentry-junior in [#3810](https://github.com/getsentry/junior/pull/3810)

#### Other

- (admin) Add enabled gateway providers setting by @BYK with @sentry-junior in [#3763](https://github.com/getsentry/junior/pull/3763)
- (artifacts) Save and restore conversation files by @thomasjiangcy with @sentry-junior in [#3748](https://github.com/getsentry/junior/pull/3748)
- (code) Show pull request size in Pull requests and Recently shipped by @BYK with @sentry-junior in [#3794](https://github.com/getsentry/junior/pull/3794)
- (db) Report Junior table row and size gauges daily by @BYK with @sentry-junior in [#3803](https://github.com/getsentry/junior/pull/3803)
- (dev) Send queue worker telemetry to Sentry Local and tail it in verify-junior by @dcramer with @sentry-junior in [#3699](https://github.com/getsentry/junior/pull/3699)
- (mcp) Return the viewer state on Conversations by @BYK with @sentry-junior in [#3775](https://github.com/getsentry/junior/pull/3775)
- (plan) Send stale open plan items back to the model by @BYK with @sentry-junior in [#3771](https://github.com/getsentry/junior/pull/3771)
- (plugins) Time prompt history reads and count the rows they read by @BYK with @sentry-junior in [#3791](https://github.com/getsentry/junior/pull/3791)
- (sentry) Show a card for user feedback links by @BYK with @sentry-junior in [#3842](https://github.com/getsentry/junior/pull/3842)
- (slack) Link failure event references to Sentry by @bruno-garcia with @sentry-junior in [#3865](https://github.com/getsentry/junior/pull/3865)
- (system) Show cache health from Sentry on the System page by @BYK with @sentry-junior in [#3891](https://github.com/getsentry/junior/pull/3891)

### Bug Fixes 🐛

Dashboard, cache, archive, GitHub, MCP, and Plan workflows improve; rename GitHub inputs, add intent with provider, and use TODO-&lt;n&gt; IDs.

#### Dashboard

- Name mentioned people in Inbox turn messages and folded notices by @BYK with @sentry-junior in [#3900](https://github.com/getsentry/junior/pull/3900)
- Retry the editor chunk by its build URL by @BYK with @sentry-junior in [#3840](https://github.com/getsentry/junior/pull/3840)
- Hold a send until the edit's cancel lands by @sentry-junior in [#3821](https://github.com/getsentry/junior/pull/3821)
- Show toasts only for actions, errors, and unseen results by @BYK with @sentry-junior in [#3790](https://github.com/getsentry/junior/pull/3790)
- Move queued text to the composer at once on edit by @BYK with @sentry-junior in [#3787](https://github.com/getsentry/junior/pull/3787)
- Show outline jumps at once with a stand-in while the page loads by @BYK with @sentry-junior in [#3767](https://github.com/getsentry/junior/pull/3767)
- Count a kept Inbox item that a loaded page holds by @BYK with @sentry-junior in [#3769](https://github.com/getsentry/junior/pull/3769)
- Keep the linked Inbox item when a link has no row by @BYK with @sentry-junior in [#3751](https://github.com/getsentry/junior/pull/3751)
- Land Message links on the reply row and its start by @lcian with @sentry-junior in [#3749](https://github.com/getsentry/junior/pull/3749)
- Send the viewer's answer with each Conversation row by @BYK with @sentry-junior in [#3720](https://github.com/getsentry/junior/pull/3720)
- Open Inbox images in the viewer, and the row from empty strip space by @BYK with @sentry-junior in [#3717](https://github.com/getsentry/junior/pull/3717)

#### Github

- Ask to resume merge conflict fixes only when a fix does not land by @BYK with @sentry-junior in [#3909](https://github.com/getsentry/junior/pull/3909)
- Ask for the requester's review again after Junior replies to a change request by @BYK with @sentry-junior in [#3883](https://github.com/getsentry/junior/pull/3883)
- Infer the repository of bare references from prose and show it in links by @BYK with @sentry-junior in [#3848](https://github.com/getsentry/junior/pull/3848)
- Ask to resume stopped merge conflict fixes, and show the conflict on Inbox asks by @BYK with @sentry-junior in [#3709](https://github.com/getsentry/junior/pull/3709)
- Close a pull request's ask before its chip says merged by @BYK with @sentry-junior in [#3779](https://github.com/getsentry/junior/pull/3779)
- Name PR and issue numbers the way event data does by @MathurAditya724 with @sentry-junior in [#3669](https://github.com/getsentry/junior/pull/3669)

#### System

- Report a busy refresh instead of reading Sentry again by @BYK with @sentry-junior in [#3908](https://github.com/getsentry/junior/pull/3908)
- Refresh cache health once at a time by @BYK with @sentry-junior in [#3904](https://github.com/getsentry/junior/pull/3904)

#### Other

- (auto-archive) Skip a Conversation whose tree needs a person by @BYK with @sentry-junior in [#3831](https://github.com/getsentry/junior/pull/3831)
- (conversations) Skip archived children in the tree state and move the feed token on a starter wait by @BYK with @sentry-junior in [#3768](https://github.com/getsentry/junior/pull/3768)
- (events) Tell the parent when a paused child drops Watch Events by @BYK with @sentry-junior in [#3898](https://github.com/getsentry/junior/pull/3898)
- (ios) Read Conversations from Junior 0.310 and log API calls by @armcknight with @sentry-junior in [#3884](https://github.com/getsentry/junior/pull/3884)
- (lint) Flag small dispatch switches by @BYK with @sentry-junior in [#3780](https://github.com/getsentry/junior/pull/3780)
- (mcp) Require an intent when searchMcpTools names a provider by @BYK with @sentry-junior in [#3890](https://github.com/getsentry/junior/pull/3890)
- (plan) Show Plan item ids to the model as TODO-<n> by @BYK with @sentry-junior in [#3852](https://github.com/getsentry/junior/pull/3852)
- (review-desk) Return a closed item when the agent closes it again by @MathurAditya724 with @sentry-junior in [#3667](https://github.com/getsentry/junior/pull/3667)
- (review-items) Tell the next Turn when a person dismisses an item by @thomasjiangcy with @sentry-junior in [#3739](https://github.com/getsentry/junior/pull/3739)
- (slack) Post no files or turn-limit notice to a detached thread by @dcramer with @sentry-junior in [#3744](https://github.com/getsentry/junior/pull/3744)

### Documentation 📚

Documentation clarifies review attention, caching headers, Slack destinations, and viewer-specific conversation state.

#### Design

- Record gaps and cuts from the 2026-11-20 audit by @sentry-junior in [#3867](https://github.com/getsentry/junior/pull/3867)
- Record Google transcript, Task archive, and Guardian placeholder gaps by @dcramer with @sentry-junior in [#3800](https://github.com/getsentry/junior/pull/3800)
- Ask for a person's attention only for a next step by @dcramer with @sentry-junior in [#3841](https://github.com/getsentry/junior/pull/3841)
- State pin-first To do and newest-first FYI order by @BYK with @sentry-junior in [#3835](https://github.com/getsentry/junior/pull/3835)

#### Other

- (api) Record why revalidated reads skip ETag on Vercel by @BYK with @sentry-junior in [#3859](https://github.com/getsentry/junior/pull/3859)
- (automations) Make the Slack Destination optional by @sentry-junior in [#3728](https://github.com/getsentry/junior/pull/3728)
- (conversations) Explain the dashboard tree state by @BYK with @sentry-junior in [#3766](https://github.com/getsentry/junior/pull/3766)

### Internal Changes 🔧

API, conversation, dashboard, memory, people, statistics, and storage work become faster, safer, and easier to operate.

#### Api

- Parse response schemas only in jsonResponse by @BYK with @sentry-junior in [#3818](https://github.com/getsentry/junior/pull/3818)
- Parse the conversation feed once per response by @BYK with @sentry-junior in [#3808](https://github.com/getsentry/junior/pull/3808)
- Budget the size of conversation feed rows by @BYK with @sentry-junior in [#3809](https://github.com/getsentry/junior/pull/3809)
- Cache the people list like conversation stats by @BYK with @sentry-junior in [#3777](https://github.com/getsentry/junior/pull/3777)

#### Budgets

- Make the dashboard bundle baseline follow main by @BYK with @sentry-junior in [#3816](https://github.com/getsentry/junior/pull/3816)
- Catch up the dashboard bundle baseline with main by @BYK with @sentry-junior in [#3786](https://github.com/getsentry/junior/pull/3786)

#### Conversations

- Read the feed with fewer statements by @BYK with @sentry-junior in [#3822](https://github.com/getsentry/junior/pull/3822)
- Read the feed in three rounds by @BYK with @sentry-junior in [#3820](https://github.com/getsentry/junior/pull/3820)
- Cap the feed activity preview at 400 chars by @BYK with @sentry-junior in [#3815](https://github.com/getsentry/junior/pull/3815)
- Answer unchanged feed pages with 304 by @BYK with @sentry-junior in [#3811](https://github.com/getsentry/junior/pull/3811)
- Find a root's tree with the root index by @BYK with @sentry-junior in [#3772](https://github.com/getsentry/junior/pull/3772)

#### Dashboard

- Revalidate polled reads on content by @sentry-junior in [#3832](https://github.com/getsentry/junior/pull/3832)
- Sort the Conversation ids that the versions poll asks for by @sentry-junior in [#3834](https://github.com/getsentry/junior/pull/3834)
- Refresh every Conversation on screen from the versions poll by @sentry-junior in [#3823](https://github.com/getsentry/junior/pull/3823)
- Keep classic-only code and cmdk out of the Inbox first load by @BYK with @sentry-junior in [#3798](https://github.com/getsentry/junior/pull/3798)
- Shard each dashboard e2e project in two by @BYK with @sentry-junior in [#3812](https://github.com/getsentry/junior/pull/3812)
- Keep the people directory across window focus by @BYK with @sentry-junior in [#3778](https://github.com/getsentry/junior/pull/3778)

#### Memory

- Clear the Memory baseline entries by @BYK with @sentry-junior in [#3910](https://github.com/getsentry/junior/pull/3910)
- Expect a reused archived write key to keep the memory archived by @BYK with @sentry-junior in [#3799](https://github.com/getsentry/junior/pull/3799)

#### People

- Group People list spend by identity before the join by @BYK with @sentry-junior in [#3783](https://github.com/getsentry/junior/pull/3783)
- Read People list hour activity once for both series by @BYK with @sentry-junior in [#3795](https://github.com/getsentry/junior/pull/3795)

#### Stats

- Hash-join unnested code change ids for outcome roots and merges by @BYK with @sentry-junior in [#3833](https://github.com/getsentry/junior/pull/3833)
- Keep Guardian hours in state and store the Brief outcome status by @BYK with @sentry-junior in [#3793](https://github.com/getsentry/junior/pull/3793)

#### Other

- (artifacts) Drop the public flag and its unique index by @thomasjiangcy with @sentry-junior in [#3747](https://github.com/getsentry/junior/pull/3747)
- (briefs) Count the Briefs of the report window, not every Brief by @BYK with @sentry-junior in [#3801](https://github.com/getsentry/junior/pull/3801)
- (evals) Accept a timer for a terse one-off reminder by @BYK with @sentry-junior in [#3849](https://github.com/getsentry/junior/pull/3849)
- (inbox) Rename the Review desk to the Inbox by @BYK with @sentry-junior in [#3850](https://github.com/getsentry/junior/pull/3850)
- (plan) Expect TODO-<n> ids in the open plan items review by @armcknight with @sentry-junior in [#3887](https://github.com/getsentry/junior/pull/3887)
- (plugins) Run core features through the feature hook sites by @BYK with @sentry-junior in [#3765](https://github.com/getsentry/junior/pull/3765)
- (queue) Mock the Queue SDK once and test the conversation consumer directly by @dcramer with @sentry-junior in [#3734](https://github.com/getsentry/junior/pull/3734)
- (self-update) Drop the PR body rule that the PR tools now state by @sentry-junior in [#3805](https://github.com/getsentry/junior/pull/3805)
- (sentry) Bump @sentry/api to 2.16.0 by @BYK with @sentry-junior in [#3905](https://github.com/getsentry/junior/pull/3905)
- (sql) Check that hot route statements do not read a big table in full by @BYK with @sentry-junior in [#3788](https://github.com/getsentry/junior/pull/3788)
- Remove isRecord and ban Record type guards by @BYK with @sentry-junior in [#3796](https://github.com/getsentry/junior/pull/3796)

## 0.310.0

Users gain clearer artifact visibility and safer public-channel automation, while skills, dashboard navigation, documentation, and focused testing become more predictable.

### New Features ✨

- (artifacts) Add a visibility column to replace the public flag by @thomasjiangcy with @sentry-junior in [#3740](https://github.com/getsentry/junior/pull/3740)
- (automations) Let web Conversations create Automations for a public Slack channel by @dcramer with @sentry-junior in [#3731](https://github.com/getsentry/junior/pull/3731)
- (slack) Make Junior read-only in Slack Connect channels by @dcramer with @sentry-junior in [#3713](https://github.com/getsentry/junior/pull/3713)

### Bug Fixes 🐛

- (skills) Unlock and show every manual-only skill a message invokes by @dcramer with @sentry-junior in [#3642](https://github.com/getsentry/junior/pull/3642)

### Documentation 📚

- (agents) Minimize visual noise in UI by @dcramer with @sentry-junior in [#3736](https://github.com/getsentry/junior/pull/3736)

### Internal Changes 🔧

- (dashboard) Keep memories out of the transcript by @dcramer with @sentry-junior in [#3733](https://github.com/getsentry/junior/pull/3733)
- (ios) Qol improvements by @armcknight and @claude in [#3725](https://github.com/getsentry/junior/pull/3725)

## 0.309.0

Users get broader dashboard and mobile workflows, more reliable integrations and reviews, clearer setup guidance, and safer, faster internal processing.

### New Features ✨

Users gain richer dashboard workflows, Google Slides editing, native iOS access, and evidence-linked review context.

#### Dashboard

- Describe the skill reference at the composer caret by @dcramer with @sentry-junior in [#3718](https://github.com/getsentry/junior/pull/3718)
- Show skill details in the composer $skill menu by @dcramer with @sentry-junior in [#3715](https://github.com/getsentry/junior/pull/3715)
- Stack Inbox items under their root Conversation, one row each by @BYK with @sentry-junior in [#3704](https://github.com/getsentry/junior/pull/3704)
- List only what needs the viewer in the Inbox by @BYK with @sentry-junior in [#3712](https://github.com/getsentry/junior/pull/3712)
- Make Inbox actions optimistic by @BYK with @sentry-junior in [#3689](https://github.com/getsentry/junior/pull/3689)
- Show one pull request card and fold FYIs in the Inbox by @BYK with @sentry-junior in [#3679](https://github.com/getsentry/junior/pull/3679)
- Add more granular Inbox snooze times by @BYK with @sentry-junior in [#3666](https://github.com/getsentry/junior/pull/3666)
- Move auto archive to the Conversation header by @BYK with @sentry-junior in [#3661](https://github.com/getsentry/junior/pull/3661)
- Fade overflowing text in the new UI instead of an ellipsis by @BYK with @sentry-junior in [#3665](https://github.com/getsentry/junior/pull/3665)
- Open the Conversation from its Inbox row, and drop expand on hover by @BYK with @sentry-junior in [#3657](https://github.com/getsentry/junior/pull/3657)
- Link to one message in a conversation by @lcian with @sentry-junior in [#3616](https://github.com/getsentry/junior/pull/3616)
- Turn the Inbox magnifier off by default by @BYK with @sentry-junior in [#3656](https://github.com/getsentry/junior/pull/3656)
- Give the new UI the classic look by @BYK with @sentry-junior in [#3649](https://github.com/getsentry/junior/pull/3649)

#### Other

- (google) Edit Google Slides and check requester access on every file read and write by @dcramer with @sentry-junior in [#3722](https://github.com/getsentry/junior/pull/3722)
- (ios) Add a native iOS client on the public MCP API by @gricha and @claude in [#3544](https://github.com/getsentry/junior/pull/3544)
- (review-desk) Show evidence and related work on question Review items by @BYK with @sentry-junior in [#3683](https://github.com/getsentry/junior/pull/3683)

### Bug Fixes 🐛

Dashboard, GitHub, Guardian, automation, and review workflows now handle errors, navigation, credentials, and data more accurately.

#### Dashboard

- Keep the skill card for caret moves before skills load by @sentry-junior in [#3724](https://github.com/getsentry/junior/pull/3724)
- Say Dismiss, name ask kinds, and show answers in the Inbox by @BYK with @sentry-junior in [#3690](https://github.com/getsentry/junior/pull/3690)
- Read the Inbox feed's reach from later pages only by @BYK with @sentry-junior in [#3708](https://github.com/getsentry/junior/pull/3708)
- Keep the tab count fresh in a background tab by @BYK with @sentry-junior in [#3706](https://github.com/getsentry/junior/pull/3706)
- Keep unsent answers when a question card closes by @BYK with @sentry-junior in [#3696](https://github.com/getsentry/junior/pull/3696)
- Make each Inbox badge count what its page shows by @BYK with @sentry-junior in [#3691](https://github.com/getsentry/junior/pull/3691)
- Keep paragraphs in Inbox summaries, and show their links as links by @BYK with @sentry-junior in [#3686](https://github.com/getsentry/junior/pull/3686)
- Remeasure a fade when its text changes by @BYK with @sentry-junior in [#3682](https://github.com/getsentry/junior/pull/3682)
- Remove duplicate cn imports by @sentry-junior in [#3670](https://github.com/getsentry/junior/pull/3670)
- Expand In flight in place with Show all by @BYK with @sentry-junior in [#3660](https://github.com/getsentry/junior/pull/3660)
- Keep a link's short name when its title is only part of it by @BYK with @sentry-junior in [#3663](https://github.com/getsentry/junior/pull/3663)
- Keep the pane on the view that opened a Conversation by @BYK with @sentry-junior in [#3662](https://github.com/getsentry/junior/pull/3662)
- Keep Inbox link lines inside their columns by @BYK with @sentry-junior in [#3658](https://github.com/getsentry/junior/pull/3658)
- Leave an Inbox row that closes elsewhere as on Dismiss by @BYK with @sentry-junior in [#3653](https://github.com/getsentry/junior/pull/3653)
- Make outline drags follow the pointer and clicks land at once by @BYK with @sentry-junior in [#3655](https://github.com/getsentry/junior/pull/3655)
- Group Interface settings as rows in one card by @BYK with @sentry-junior in [#3648](https://github.com/getsentry/junior/pull/3648)

#### Github

- Do not ask a reviewer again after they approve by @BYK with @sentry-junior in [#3698](https://github.com/getsentry/junior/pull/3698)
- State PR description rules in the body param by @MathurAditya724 with @sentry-junior in [#3668](https://github.com/getsentry/junior/pull/3668)
- Ask the requester to review again after changes by @BYK with @sentry-junior in [#3685](https://github.com/getsentry/junior/pull/3685)

#### Guardian

- Narrow the credential fact and cover it in Guardian evals by @sentry-junior in [#3707](https://github.com/getsentry/junior/pull/3707)
- Tell Guardian which domains get each plugin's Sandbox credential by @MathurAditya724 with @sentry-junior in [#3694](https://github.com/getsentry/junior/pull/3694)

#### Other

- (automations) Repair run cost and last run from the 0117 rollout by @BYK with @sentry-junior in [#3615](https://github.com/getsentry/junior/pull/3615)
- (cache-warming) Credit history savings only to recorded warmups by @BYK with @sentry-junior in [#3681](https://github.com/getsentry/junior/pull/3681)
- (ci) Fix the workspace lint failures on main by @BYK with @sentry-junior in [#3711](https://github.com/getsentry/junior/pull/3711)
- (fan-out) Use mapBounded at the sites from #3635 by @BYK with @sentry-junior in [#3650](https://github.com/getsentry/junior/pull/3650)
- (review-desk) Cap related work per subject, not per page by @BYK with @sentry-junior in [#3701](https://github.com/getsentry/junior/pull/3701)
- (stats) Share one reload for an old-shape cached report by @BYK with @sentry-junior in [#3678](https://github.com/getsentry/junior/pull/3678)

### Documentation 📚

- (design) Record a classic Inbox gap and delete closed Guardian gaps by @sentry-junior in [#3697](https://github.com/getsentry/junior/pull/3697)
- Refresh contributor docs and delete finished plans by @joshuarli with @sentry-junior in [#3517](https://github.com/getsentry/junior/pull/3517)

### Internal Changes 🔧

Internal workflows run concurrently; API report consumers must use day or hour series; egress checks validate Node fetch headers without behavior changes.

#### Chat

- Run independent Slack, skill and watch reads at once by @BYK with @sentry-junior in [#3635](https://github.com/getsentry/junior/pull/3635)
- Run independent task-execution and agent reads at once by @BYK with @sentry-junior in [#3633](https://github.com/getsentry/junior/pull/3633)

#### Dashboard

- Wait for the answer before the answered-ask test leaves the Inbox by @armcknight and @claude in [#3721](https://github.com/getsentry/junior/pull/3721)
- Load System overview sections without waiting on plugins by @BYK with @sentry-junior in [#3674](https://github.com/getsentry/junior/pull/3674)
- Share one core style between both dashboards by @BYK with @sentry-junior in [#3659](https://github.com/getsentry/junior/pull/3659)
- Use system Chrome for e2e only in GitHub Actions by @lcian with @sentry-junior in [#3654](https://github.com/getsentry/junior/pull/3654)

#### Ios

- Upload signed betas to TestFlight by @armcknight and @claude in [#3606](https://github.com/getsentry/junior/pull/3606)
- Build, test, and screenshot the iOS app by @armcknight and @claude in [#3605](https://github.com/getsentry/junior/pull/3605)

#### Lint

- Check dashboard polls with oxlint, not ast-grep by @BYK with @sentry-junior in [#3684](https://github.com/getsentry/junior/pull/3684)
- Catch more unbounded fan-out and fix the reads it finds by @BYK with @sentry-junior in [#3680](https://github.com/getsentry/junior/pull/3680)

#### Other

- (agent-dispatch) Recover invocation appends per mailbox at once by @BYK with @sentry-junior in [#3652](https://github.com/getsentry/junior/pull/3652)
- (api) Read conversation stats in one round and cache them by @BYK with @sentry-junior in [#3675](https://github.com/getsentry/junior/pull/3675)
- (budgets) Add savings SQL budget and dashboard bundle size check by @BYK with @sentry-junior in [#3677](https://github.com/getsentry/junior/pull/3677)
- (egress) Prove the browser check with real Node fetch headers by @dcramer with @sentry-junior in [#3644](https://github.com/getsentry/junior/pull/3644)
- (fan-out) Map bounded work with mapBounded by @BYK with @sentry-junior in [#3646](https://github.com/getsentry/junior/pull/3646)
- (github) Close PRs with no activity after 5 days by @dcramer with @sentry-junior in [#3723](https://github.com/getsentry/junior/pull/3723)
- (people) Bound the People list to 90 days and index Turn metrics by @BYK with @sentry-junior in [#3647](https://github.com/getsentry/junior/pull/3647)
- (prompt) Write, escape, and read prompt tags in one module by @BYK with @sentry-junior in [#3534](https://github.com/getsentry/junior/pull/3534)
- (reporting) Read plugin report data in one round by @BYK with @sentry-junior in [#3676](https://github.com/getsentry/junior/pull/3676)
- Remove unused exports by @MathurAditya724 with @sentry-junior in [#3579](https://github.com/getsentry/junior/pull/3579)

## 0.308.0

### New Features ✨

- (agents) Let a root's child agents start their own by default by @dcramer with @sentry-junior in [#3641](https://github.com/getsentry/junior/pull/3641)
- (dashboard) Suggest skills when you type $ in the composer by @sergical and @dcramer with @sentry-junior in [#3611](https://github.com/getsentry/junior/pull/3611)

### Bug Fixes 🐛

- (egress) Stop treating Node fetch as a browser by @dcramer with @sentry-junior in [#3643](https://github.com/getsentry/junior/pull/3643)
- (slack) Keep Markdown table rows together in replies by @sergical with @sentry-junior in [#3115](https://github.com/getsentry/junior/pull/3115)

## 0.307.1

### Bug Fixes 🐛

- (nitro) Bundle the @sentry/nitro runtime plugin in nitro dev by @dcramer with @sentry-junior in [#3634](https://github.com/getsentry/junior/pull/3634)
- (release) Apply Junior's release-age policy strictly in the release consumer by @dcramer with @sentry-junior in [#3638](https://github.com/getsentry/junior/pull/3638)

## 0.307.0

Junior now offers richer workflows and navigation, safer request handling, clearer recovery and operations, stronger documentation, and more bounded internal execution.

### Breaking Changes 🛠

- (state) Wait for or report held locks instead of throwing by @MathurAditya724 with @sentry-junior in [#3588](https://github.com/getsentry/junior/pull/3588)

### New Features ✨

Users gain richer dashboard navigation, broader Guardian review, skill chaining, searchable history, precise money handling, and workflow alerts.

#### Dashboard

- Put the outline on the right when it replaces the scrollbar by @BYK with @sentry-junior in [#3593](https://github.com/getsentry/junior/pull/3593)
- Let the outline replace the transcript scrollbar by @BYK with @sentry-junior in [#3563](https://github.com/getsentry/junior/pull/3563)
- Show the author, time, and reply in every outline preview by @BYK with @sentry-junior in [#3537](https://github.com/getsentry/junior/pull/3537)
- Add Send feedback to the new UI and tag events with the UI shell by @BYK with @sentry-junior in [#3561](https://github.com/getsentry/junior/pull/3561)
- Add the new Inbox UI behind the per-user switch by @BYK, @dcramer and @betegon with @sentry-junior in [#3035](https://github.com/getsentry/junior/pull/3035)

#### Guardian

- Review every bash command by @dcramer with @sentry-junior in [#3602](https://github.com/getsentry/junior/pull/3602)
- Let plugins add destination facts to the Guardian system prompt by @dcramer with @sentry-junior in [#3596](https://github.com/getsentry/junior/pull/3596)
- Review createPreview before it opens a public URL by @dcramer with @sentry-junior in [#3601](https://github.com/getsentry/junior/pull/3601)

#### Skills

- Cover the transcript composer in verify-junior by @dcramer with @sentry-junior in [#3630](https://github.com/getsentry/junior/pull/3630)
- Load manual-only skills that a loaded skill names by @dcramer with @sentry-junior in [#3626](https://github.com/getsentry/junior/pull/3626)

#### Other

- (conversations) Search a Conversation's event history by words and meaning by @BYK with @sentry-junior in [#3564](https://github.com/getsentry/junior/pull/3564)
- (db) Store money as integer micro-USD by @BYK with @sentry-junior in [#3621](https://github.com/getsentry/junior/pull/3621)
- (sentry) Show Sentry alert cards with the viewer's own read by @BYK with @sentry-junior in [#3618](https://github.com/getsentry/junior/pull/3618)

### Bug Fixes 🐛

Paused workflows recover correctly, dashboard failures are clearer, verification is broader, and Sandbox and Sentry protections enforce safer request behavior.

#### Automations

- Resume a paused dispatch with its own routing by @MathurAditya724 with @sentry-junior in [#3592](https://github.com/getsentry/junior/pull/3592)
- Show the saved status on event Automation cards by @MathurAditya724 with @sentry-junior in [#3548](https://github.com/getsentry/junior/pull/3548)

#### Dashboard

- Stop the flaky inbox e2e failures on main by @MathurAditya724 with @sentry-junior in [#3589](https://github.com/getsentry/junior/pull/3589)
- Let the Inbox hold go on any scroll it did not make by @BYK with @sentry-junior in [#3583](https://github.com/getsentry/junior/pull/3583)
- Let the Inbox hold go when the reader scrolls by @BYK with @sentry-junior in [#3571](https://github.com/getsentry/junior/pull/3571)
- Follow up on the new dashboard review by @BYK with @sentry-junior in [#3562](https://github.com/getsentry/junior/pull/3562)

#### Skills

- Make verify-junior instance helper portable and self-cleaning by @sentry-junior in [#3542](https://github.com/getsentry/junior/pull/3542)
- Prove verify-junior features by driving Junior, in the pstack shape by @dcramer with @sentry-junior in [#3607](https://github.com/getsentry/junior/pull/3607)

#### Other

- (ai) Give structured output room for reasoning by @MathurAditya724 with @sentry-junior in [#3577](https://github.com/getsentry/junior/pull/3577)
- (cache-warming) Drop every Unicode escape before the history scan parses a message by @BYK with @sentry-junior in [#3557](https://github.com/getsentry/junior/pull/3557)
- (cli) Fail check when a plugin package cannot load by @MathurAditya724 with @sentry-junior in [#3546](https://github.com/getsentry/junior/pull/3546)
- (compaction) Search history before calling a detail unknown by @BYK with @sentry-junior in [#3595](https://github.com/getsentry/junior/pull/3595)
- (dispatch) Give every dispatch turn result an outcome by @MathurAditya724 with @sentry-junior in [#3580](https://github.com/getsentry/junior/pull/3580)
- (egress) Add Sandbox credentials only to requests that ask for them by @dcramer with @sentry-junior in [#3556](https://github.com/getsentry/junior/pull/3556)
- (evals) Match the spills path in the Code Mode output-limit eval by @BYK with @sentry-junior in [#3575](https://github.com/getsentry/junior/pull/3575)
- (linear) Attribute Linear issues to Junior instead of the requester by @szokeasaurusrex with @sentry-junior in [#3581](https://github.com/getsentry/junior/pull/3581)
- (review-items) Post no Slack card in a detached thread by @thomasjiangcy with @sentry-junior in [#3549](https://github.com/getsentry/junior/pull/3549)
- (search) Rank tool calls below results and leave out the Turn's input by @sentry-junior in [#3619](https://github.com/getsentry/junior/pull/3619)
- (sentry) Deny organization, project, and user deletion on egress by @dcramer with @sentry-junior in [#3550](https://github.com/getsentry/junior/pull/3550)
- (slack) Keep Work Object metadata within Slack's size limit by @MathurAditya724 with @sentry-junior in [#3553](https://github.com/getsentry/junior/pull/3553)
- (tools) Correct searchTools params previews and wording by @MathurAditya724 with @sentry-junior in [#3530](https://github.com/getsentry/junior/pull/3530)

### Documentation 📚

Operators can understand child agents, Guardian, and Sandbox credential policies through expanded design documentation.

#### Design

- Add the child agents design doc by @dcramer with @sentry-junior in [#3597](https://github.com/getsentry/junior/pull/3597)
- Add the Guardian design doc by @dcramer with @sentry-junior in [#3599](https://github.com/getsentry/junior/pull/3599)
- Record sandbox credential gaps and fix design doc drift by @dcramer with @sentry-junior in [#3598](https://github.com/getsentry/junior/pull/3598)
- Add sandbox credentials design doc by @dcramer with @sentry-junior in [#3554](https://github.com/getsentry/junior/pull/3554)

### Internal Changes 🔧

Performance, evaluation, tracing, concurrency, Slack cleanup, search, OAuth, and test workflows become more bounded and consistent.

#### Automations

- Store last run, skip repeat facets, narrow refreshes by @BYK with @sentry-junior in [#3572](https://github.com/getsentry/junior/pull/3572)
- Page and index the Automations list, and expand rows in the new UI by @BYK with @sentry-junior in [#3570](https://github.com/getsentry/junior/pull/3570)

#### Dashboard

- Bundle only core browser tracing by @BYK with @sentry-junior in [#3623](https://github.com/getsentry/junior/pull/3623)
- Give the e2e server boot its own time limit by @BYK with @sentry-junior in [#3624](https://github.com/getsentry/junior/pull/3624)
- Split the conversation views e2e test by feature by @BYK with @sentry-junior in [#3617](https://github.com/getsentry/junior/pull/3617)
- Make visual review screenshots stable across runs by @BYK with @sentry-junior in [#3566](https://github.com/getsentry/junior/pull/3566)

#### Evals

- Embed with voyage-4-lite in agent evals by @BYK with @sentry-junior in [#3614](https://github.com/getsentry/junior/pull/3614)
- Run evals when core tool code changes by @BYK with @sentry-junior in [#3613](https://github.com/getsentry/junior/pull/3613)
- Run evals when the compaction note changes by @BYK with @sentry-junior in [#3603](https://github.com/getsentry/junior/pull/3603)
- Find the mail host by meaning with opaque host names by @BYK with @sentry-junior in [#3591](https://github.com/getsentry/junior/pull/3591)

#### Perf

- Add SQL and API request budgets for hot routes by @BYK with @sentry-junior in [#3576](https://github.com/getsentry/junior/pull/3576)
- Share one fan-out cap, and rename nested Threads in feeds by @BYK with @sentry-junior in [#3578](https://github.com/getsentry/junior/pull/3578)

#### Slack

- Remove dead Chat SDK handler helpers by @MathurAditya724 with @sentry-junior in [#3569](https://github.com/getsentry/junior/pull/3569)
- Remove unused Chat SDK ingress by @MathurAditya724 with @sentry-junior in [#3552](https://github.com/getsentry/junior/pull/3552)

#### Other

- (chat) Run independent sandbox, plugin and tool work at once by @BYK with @sentry-junior in [#3631](https://github.com/getsentry/junior/pull/3631)
- (db) Share one Postgres error code check that follows cause by @MathurAditya724 with @sentry-junior in [#3551](https://github.com/getsentry/junior/pull/3551)
- (embeddings) Share embedding helpers across Conversations, events and memories by @BYK with @sentry-junior in [#3586](https://github.com/getsentry/junior/pull/3586)
- (lint) Enforce bounded async work and narrow query refreshes by @BYK with @sentry-junior in [#3573](https://github.com/getsentry/junior/pull/3573)
- (oauth) Use shared authorizationId in OAuth callbacks by @MathurAditya724 with @sentry-junior in [#3547](https://github.com/getsentry/junior/pull/3547)
- (people) Bound and pre-group the People list and profile reads by @BYK with @sentry-junior in [#3629](https://github.com/getsentry/junior/pull/3629)
- (sandbox) Move scratch files under one root with hashed paths by @thomasjiangcy with @sentry-junior in [#3545](https://github.com/getsentry/junior/pull/3545)
- (search) Move shared ranking primitives into @sentry/junior-search by @BYK with @sentry-junior in [#3594](https://github.com/getsentry/junior/pull/3594)
- Run CI and evals for the core-next integration branch by @thomasjiangcy with @sentry-junior in [#3632](https://github.com/getsentry/junior/pull/3632)
- Read Meet records, junior check files and Slack workspaces at once by @BYK with @sentry-junior in [#3628](https://github.com/getsentry/junior/pull/3628)
- Remove OpenSpec by @dcramer with @sentry-junior in [#3518](https://github.com/getsentry/junior/pull/3518)
- Replace value switches with typed maps by @BYK with @sentry-junior in [#3622](https://github.com/getsentry/junior/pull/3622)
- Clear the await-in-loop baseline outside chat by @sentry-junior in [#3584](https://github.com/getsentry/junior/pull/3584)

## 0.306.0

Junior now supports broader workflows, clearer operations, stronger automation handling, better documentation, and more compatible internals, with one plugin migration required.

### Breaking Changes 🛠

- (github) Reject pull requests that name no requester by @dcramer with @sentry-junior in [#3531](https://github.com/getsentry/junior/pull/3531)

### New Features ✨

GitHub issue workflows, timezone-aware prompts, quieter Slack detachment, durable conversation plans, unified trust checks, and project verification now improve Junior.

#### Github

- Ask whether to implement an issue after createIssue by @dcramer with @sentry-junior in [#3540](https://github.com/getsentry/junior/pull/3540)
- Watch issues after createIssue and updateIssue by @dcramer with @sentry-junior in [#3533](https://github.com/getsentry/junior/pull/3533)

#### Prompt

- Give the asker's timezone on web Turns too by @thomasjiangcy with @sentry-junior in [#3510](https://github.com/getsentry/junior/pull/3510)
- Give clock times in UTC and the asker's timezone by @lcian with @sentry-junior in [#3508](https://github.com/getsentry/junior/pull/3508)

#### Other

- (conversations) Tell the Slack thread when a conversation detaches by @dcramer with @sentry-junior in [#3536](https://github.com/getsentry/junior/pull/3536)
- (events) Deliver Quiet Watch Events as Conversation notes by @dcramer with @sentry-junior in [#3539](https://github.com/getsentry/junior/pull/3539)
- (lint) Reject optional services that fall back to the production function by @dcramer with @sentry-junior in [#3523](https://github.com/getsentry/junior/pull/3523)
- (plan) Keep a durable plan per Conversation with delta updates by @BYK with @sentry-junior in [#3457](https://github.com/getsentry/junior/pull/3457)
- (skills) Add verify-junior verification skill by @dcramer with @sentry-junior in [#3541](https://github.com/getsentry/junior/pull/3541)
- (trust) One identity and trust layer for Slack, Identity dispatch, and Event authors by @dcramer with @sentry-junior in [#3404](https://github.com/getsentry/junior/pull/3404)

### Bug Fixes 🐛

Sandbox retries and diagnostics, clearer dashboard interactions, and unified conversation prompts improve automation handling, sender context, caching, and no-outcome behavior.

#### Agent

- Retry a Turn after a transient sandbox failure between steps by @thomasjiangcy with @sentry-junior in [#3515](https://github.com/getsentry/junior/pull/3515)
- Report a failed run once, from the agent run by @thomasjiangcy with @sentry-junior in [#3511](https://github.com/getsentry/junior/pull/3511)

#### Dashboard

- Merge repeated Event lines in a batched Event message by @lcian with @sentry-junior in [#3512](https://github.com/getsentry/junior/pull/3512)
- Make the tab icon count larger and easier to read by @BYK with @sentry-junior in [#3505](https://github.com/getsentry/junior/pull/3505)
- Open the row sheet on a long press of a pinned card by @betegon with @sentry-junior in [#3509](https://github.com/getsentry/junior/pull/3509)

#### Other

- (agents) Give a Thread one system prompt and tool list by @sentry-junior in [#3500](https://github.com/getsentry/junior/pull/3500)
- (automations) Keep a non-creator requester's "me" as their mention by @BYK with @sentry-junior in [#3501](https://github.com/getsentry/junior/pull/3501)
- (cache-warming) Skip NUL escapes when the history scan reads a message by @BYK with @sentry-junior in [#3528](https://github.com/getsentry/junior/pull/3528)
- (prompt) Send one system prompt per Automation Conversation by @BYK with @sentry-junior in [#3513](https://github.com/getsentry/junior/pull/3513)

### Documentation 📚

- (design) Add design docs for Automations, GitHub, and the Review desk by @dcramer with @sentry-junior in [#3521](https://github.com/getsentry/junior/pull/3521)

### Internal Changes 🔧

- (cache-warming) Read replay fields from payload keys by @sentry-junior in [#3529](https://github.com/getsentry/junior/pull/3529)
- (checkpoint) Load the runtime graph before the first test runs by @thomasjiangcy with @sentry-junior in [#3516](https://github.com/getsentry/junior/pull/3516)
- (tools) Check dispatcher input with its zod schema by @MathurAditya724 with @sentry-junior in [#3507](https://github.com/getsentry/junior/pull/3507)

## 0.305.0

Junior users get clearer search results, more dependable automation and dashboard state, and cleaner mobile status display.

### New Features ✨

- (tools) Return a params summary instead of full schemas from searchTools by @MathurAditya724 with @sentry-junior in [#3496](https://github.com/getsentry/junior/pull/3496)

### Bug Fixes 🐛

Child agents, automation counts, live prompts, dashboard state/version notices, Datadog distributions, queue deadlines, Slack references, and executeTool intent handling improve correctness.

- (agents) Give child Turns one system prompt and tool set on every path by @BYK with @sentry-junior in [#3315](https://github.com/getsentry/junior/pull/3315)
- (automations) Count automated turns, not replies, in the limit notice by @MathurAditya724 with @sentry-junior in [#3493](https://github.com/getsentry/junior/pull/3493)
- (compaction) Send the live system prompt in background summaries by @thomasjiangcy with @sentry-junior in [#3499](https://github.com/getsentry/junior/pull/3499)
- (dashboard) Keep the sidebar when a newer server adds response fields by @MathurAditya724 with @sentry-junior in [#3502](https://github.com/getsentry/junior/pull/3502)
- (datadog) Count distribution events with count:, not sum: by @lcian with @sentry-junior in [#3504](https://github.com/getsentry/junior/pull/3504)
- (queue) Give each queue delivery its own request deadline by @MathurAditya724 with @sentry-junior in [#3494](https://github.com/getsentry/junior/pull/3494)
- (slack) Keep annotation Work Object references within Slack's limit by @MathurAditya724 with @sentry-junior in [#3497](https://github.com/getsentry/junior/pull/3497)
- (tools) Accept top-level intent on executeTool like callMcpTool by @MathurAditya724 with @sentry-junior in [#3495](https://github.com/getsentry/junior/pull/3495)

### Internal Changes 🔧

- (dashboard) Keep the home card status badge inside its tile by @betegon with @sentry-junior in [#3077](https://github.com/getsentry/junior/pull/3077)

## 0.304.0

Users gain richer content and clearer operations, while navigation, reporting, continuation, validation, and review workflows become more dependable.

### New Features ✨

Junior adds richer feeds and attachments, clearer navigation, improved Pi continuation and capability handling, plus feedback reporting.

#### Api

- Feed links on url Attachments by @BYK with @sentry-junior in [#3483](https://github.com/getsentry/junior/pull/3483)
- Feed media and links, and richer sidebar annotations by @BYK with @sentry-junior in [#3449](https://github.com/getsentry/junior/pull/3449)

#### Attachments

- Store large Slack files on first use by @thomasjiangcy with @sentry-junior in [#3491](https://github.com/getsentry/junior/pull/3491)
- Transcribe audio and video attachments with transcribeAudio by @thomasjiangcy with @sentry-junior in [#3489](https://github.com/getsentry/junior/pull/3489)
- Sign a short-lived download URL for one stored object by @thomasjiangcy with @sentry-junior in [#3488](https://github.com/getsentry/junior/pull/3488)

#### Dashboard

- Open the row menu on a long press of a home card by @betegon with @sentry-junior in [#3311](https://github.com/getsentry/junior/pull/3311)
- Polish the conversation transcript view by @betegon with @sentry-junior in [#3260](https://github.com/getsentry/junior/pull/3260)
- Compact object and ask cards in the conversation view by @betegon with @sentry-junior in [#3387](https://github.com/getsentry/junior/pull/3387)
- Pick new conversation visibility from a select by @betegon with @sentry-junior in [#3016](https://github.com/getsentry/junior/pull/3016)
- Show the Inbox count in the tab title and icon by @BYK with @sentry-junior in [#3460](https://github.com/getsentry/junior/pull/3460)
- Count every code change in the repository state tabs and mark idle changes by @BYK with @sentry-junior in [#3464](https://github.com/getsentry/junior/pull/3464)

#### Pi

- Save later Pi system messages in agent history by @thomasjiangcy with @sentry-junior in [#3482](https://github.com/getsentry/junior/pull/3482)
- Declare mid-conversation system message support for Opus 5.5 and GPT-6 Luna by @thomasjiangcy with @sentry-junior in [#3481](https://github.com/getsentry/junior/pull/3481)

#### Other

- (prompt) Send capability lists as Pi system sections by @thomasjiangcy with @sentry-junior in [#3484](https://github.com/getsentry/junior/pull/3484)
- (tools) Let the agent report tool problems as Sentry feedback by @betegon with @sentry-junior in [#3382](https://github.com/getsentry/junior/pull/3382)

### Bug Fixes 🐛

Junior fixes lint coverage, preserves dashboard navigation, improves cost and status reporting, and keeps configured names and event ownership consistent.

#### Lint

- Catch wrapped Slack receivers, postChannelMessage, and ai subpaths by @dcramer with @sentry-junior in [#3470](https://github.com/getsentry/junior/pull/3470)
- Close gaps in the model and Slack post boundaries by @dcramer with @sentry-junior in [#3468](https://github.com/getsentry/junior/pull/3468)

#### Other

- (compaction) Say where replaced detail stays readable by @thomasjiangcy with @sentry-junior in [#3490](https://github.com/getsentry/junior/pull/3490)
- (core) Record web search and image generation cost by @dcramer with @sentry-junior in [#3467](https://github.com/getsentry/junior/pull/3467)
- (dashboard) Keep a linked Settings section in view and in the URL by @BYK with @sentry-junior in [#3462](https://github.com/getsentry/junior/pull/3462)
- (github) Stop posting PR status updates from the maintenance Watch by @dcramer with @sentry-junior in [#3469](https://github.com/getsentry/junior/pull/3469)
- (runtime) Remove hardcoded bot names from package source by @dcramer with @sentry-junior in [#3487](https://github.com/getsentry/junior/pull/3487)
- (slack) Use the owning Conversation id, not the Slack thread id by @dcramer with @sentry-junior in [#3465](https://github.com/getsentry/junior/pull/3465)
- (tools) Use the configured bot name in agent feedback by @betegon with @sentry-junior in [#3492](https://github.com/getsentry/junior/pull/3492)

### Internal Changes 🔧

Junior standardizes review pagination, dashboard time output, dependency checks, replay data, test timing, and compile-time log-name validation.

- (api) Page review items with the shared page cursor by @BYK with @sentry-junior in [#3453](https://github.com/getsentry/junior/pull/3453)
- (dashboard) Share time formatting through native Intl formatters by @BYK with @sentry-junior in [#3485](https://github.com/getsentry/junior/pull/3485)
- (deps) Fail lint when a lockstep package family resolves to two versions by @dcramer with @sentry-junior in [#3475](https://github.com/getsentry/junior/pull/3475)
- (evals) Let Roach replay requests with Pi run timing by @thomasjiangcy with @sentry-junior in [#3466](https://github.com/getsentry/junior/pull/3466)
- (junior) Start every test at the start of a clock minute by @dcramer with @sentry-junior in [#3478](https://github.com/getsentry/junior/pull/3478)
- (logging) Check log event names with tsc instead of ast-grep by @dcramer with @sentry-junior in [#3477](https://github.com/getsentry/junior/pull/3477)

## 0.303.0

### Breaking Changes 🛠

- (objects) Route typed GitHub references in messages through link cards by @BYK with @sentry-junior in [#3441](https://github.com/getsentry/junior/pull/3441)

### New Features ✨

#### Api

- Code state filter, change counts and idle, and People paging by @BYK with @sentry-junior in [#3439](https://github.com/getsentry/junior/pull/3439)
- Review item sort, status filter and bundle counts, and Automations owner filter by @BYK with @sentry-junior in [#3445](https://github.com/getsentry/junior/pull/3445)

#### Dashboard

- Show Settings as one page with section anchors by @BYK with @sentry-junior in [#3452](https://github.com/getsentry/junior/pull/3452)
- Add the per-user experimental UI switch and split UI shells by @BYK with @sentry-junior in [#3446](https://github.com/getsentry/junior/pull/3446)

#### Github

- Add the pull request number to review items by @BYK with @sentry-junior in [#3455](https://github.com/getsentry/junior/pull/3455)
- Show pasted GitHub issue and pull request links as cards by @BYK with @sentry-junior in [#3429](https://github.com/getsentry/junior/pull/3429)

#### Sentry

- Show Sentry monitor cards with the viewer's own read by @BYK with @sentry-junior in [#3448](https://github.com/getsentry/junior/pull/3448)
- Show Sentry dashboard cards with the viewer's own read by @BYK with @sentry-junior in [#3434](https://github.com/getsentry/junior/pull/3434)
- Show Sentry release cards with the viewer's own read by @BYK with @sentry-junior in [#3427](https://github.com/getsentry/junior/pull/3427)

#### Other

- (lint) Stop new type assertions in production source by @dcramer with @sentry-junior in [#3438](https://github.com/getsentry/junior/pull/3438)

### Bug Fixes 🐛

- (agents) Drop the parent message limit for children without a row by @dcramer with @sentry-junior in [#3312](https://github.com/getsentry/junior/pull/3312)
- (annotations) Stop read-only tools from saving Annotations by @dcramer with @sentry-junior in [#3437](https://github.com/getsentry/junior/pull/3437)
- (api) Read review item subject types from link objectTypes by @sentry-junior in [#3458](https://github.com/getsentry/junior/pull/3458)
- (cache-warming) Replay answer tool endings and Automation pending work by @BYK with @sentry-junior in [#3426](https://github.com/getsentry/junior/pull/3426)
- (cli) Use the deployment's Redis for snapshot create in Vercel builds by @thomasjiangcy with @sentry-junior in [#3425](https://github.com/getsentry/junior/pull/3425)
- (deps) Pin Pi to 1.5.2 by @thomasjiangcy with @sentry-junior in [#3424](https://github.com/getsentry/junior/pull/3424)
- (example) Build workspace packages before junior upgrade on Vercel by @joshuarli with @sentry-junior in [#3430](https://github.com/getsentry/junior/pull/3430)
- (personal-tokens) Renew Preview records when the Sandbox resumes by @BYK with @sentry-junior in [#3459](https://github.com/getsentry/junior/pull/3459)
- (sentry) Declare monitor link objectTypes by @BYK with @sentry-junior in [#3461](https://github.com/getsentry/junior/pull/3461)
- (tests) Use index access in the objects API test by @BYK with @sentry-junior in [#3436](https://github.com/getsentry/junior/pull/3436)
- (turns) Make noReply post nothing by @dcramer with @sentry-junior in [#3433](https://github.com/getsentry/junior/pull/3433)

### Internal Changes 🔧

#### Lint

- Check ast-grep exceptions by @dcramer with @sentry-junior in [#3442](https://github.com/getsentry/junior/pull/3442)
- Enforce preserve-caught-error by @dcramer with @sentry-junior in [#3440](https://github.com/getsentry/junior/pull/3440)

#### Other

- (api) Read open and archived review items at once by @sentry-junior in [#3450](https://github.com/getsentry/junior/pull/3450)
- (cache-warming) Await tool wait warmup cost writes by @joshuarli with @sentry-junior in [#3432](https://github.com/getsentry/junior/pull/3432)
- (telemetry) Check log event name shape by @dcramer with @sentry-junior in [#3443](https://github.com/getsentry/junior/pull/3443)
- Modernize developer tooling (pnpm 12, type-aware Oxlint, strict TS, oxfmt, tsdown) by @joshuarli with @sentry-junior in [#3422](https://github.com/getsentry/junior/pull/3422)

## 0.302.0

People get richer views and more dependable workflows, while private content access is stricter and plugin authors must adopt the new hook contract.

### New Features ✨

Dashboard, GitHub, Sentry, search, and Notion gain richer views; private Notion cards require a usable viewer login or show no card.

#### Dashboard

- Show cache warming savings on the System page by @BYK with @sentry-junior in [#3401](https://github.com/getsentry/junior/pull/3401)
- Show the question in a hover card on Review item records by @BYK with @sentry-junior in [#3407](https://github.com/getsentry/junior/pull/3407)
- Show Draft on the Code page by @BYK with @sentry-junior in [#3405](https://github.com/getsentry/junior/pull/3405)
- Render people like GitHub mentions by @BYK with @sentry-junior in [#3400](https://github.com/getsentry/junior/pull/3400)
- Render links as links, and cards only for standalone links by @BYK with @sentry-junior in [#3381](https://github.com/getsentry/junior/pull/3381)

#### Github

- Show other conversations on a pull request in getPullRequest by @dcramer with @sentry-junior in [#3411](https://github.com/getsentry/junior/pull/3411)
- Add a checks.passed Event when every check suite on a PR head passes by @BYK with @sentry-junior in [#3385](https://github.com/getsentry/junior/pull/3385)
- Keep drafts that would ping code owners or break AGENTS.md by @BYK with @sentry-junior in [#3380](https://github.com/getsentry/junior/pull/3380)

#### Sentry

- Show Sentry event cards with the viewer's own read by @BYK with @sentry-junior in [#3420](https://github.com/getsentry/junior/pull/3420)
- Show Sentry trace cards with the viewer's own read by @BYK with @sentry-junior in [#3418](https://github.com/getsentry/junior/pull/3418)
- Show Explore chart cards with the viewer's own query by @BYK with @sentry-junior in [#3408](https://github.com/getsentry/junior/pull/3408)
- Link the configured project's issue short ids in replies by @BYK with @sentry-junior in [#3402](https://github.com/getsentry/junior/pull/3402)
- Show Sentry issue links as cards for viewers who can open them by @BYK with @sentry-junior in [#3367](https://github.com/getsentry/junior/pull/3367)

#### Other

- (conversations) Rank Conversation search by Conversation embeddings by @dcramer with @sentry-junior in [#3334](https://github.com/getsentry/junior/pull/3334)
- (google) Preview Google Drive files and folders by @BYK with @sentry-junior in [#3372](https://github.com/getsentry/junior/pull/3372)
- (hex) Allow read-only Hex project tools by @abennett87 with @sentry-junior in [#3384](https://github.com/getsentry/junior/pull/3384)
- (notion) Show Notion page links as cards through the viewer's Notion MCP login by @BYK with @sentry-junior in [#3409](https://github.com/getsentry/junior/pull/3409)
- (objects) Draw a trend sparkline on Ticket cards, starting with Sentry issues by @BYK with @sentry-junior in [#3373](https://github.com/getsentry/junior/pull/3373)

### Bug Fixes 🐛

Cache warming, dashboards, GitHub workflows, run termination, Slack cards, charts, and Pi receive targeted correctness and usability fixes.

#### Cache Warming

- Refresh definition records on each publish by @sentry-junior in [#3416](https://github.com/getsentry/junior/pull/3416)
- Stop warming definitions that another deployment changed by @BYK with @sentry-junior in [#3210](https://github.com/getsentry/junior/pull/3210)

#### Dashboard

- Keep hover cards in place and inside the window by @BYK with @sentry-junior in [#3415](https://github.com/getsentry/junior/pull/3415)
- Keep hover card height stable across refetches and prefer object fetch time by @sentry-junior in [#3414](https://github.com/getsentry/junior/pull/3414)
- Show when an object card was fetched and keep hover card height stable by @BYK with @sentry-junior in [#3413](https://github.com/getsentry/junior/pull/3413)
- Name the site on web page cards, not 'Web page · junior' by @BYK with @sentry-junior in [#3406](https://github.com/getsentry/junior/pull/3406)
- Keep Review item rows one height while scrolling by @BYK with @sentry-junior in [#3399](https://github.com/getsentry/junior/pull/3399)
- Show cache warming only for providers Junior runs by @BYK with @sentry-junior in [#3394](https://github.com/getsentry/junior/pull/3394)

#### Github

- Fix merge conflicts only on pull requests people work on by @BYK and @dcramer with @sentry-junior in [#3383](https://github.com/getsentry/junior/pull/3383)
- Keep commit attribution when a command overrides core.hooksPath by @dcramer with @sentry-junior in [#3396](https://github.com/getsentry/junior/pull/3396)

#### Other

- (agent) Do not yield after a step that ends the run by @BYK with @sentry-junior in [#3398](https://github.com/getsentry/junior/pull/3398)
- (deps) Pin Pi to 0.99.2 by @thomasjiangcy with @sentry-junior in [#3377](https://github.com/getsentry/junior/pull/3377)
- (review-items) Post one Slack card per thread by @dcramer with @sentry-junior in [#3412](https://github.com/getsentry/junior/pull/3412)
- (sentry) Name the aggregate of each group in a multi-axis chart by @sentry-junior in [#3419](https://github.com/getsentry/junior/pull/3419)

### Documentation 📚

- (demo-video) End videos on what the subject is by @dcramer with @sentry-junior in [#3421](https://github.com/getsentry/junior/pull/3421)

### Internal Changes 🔧

- (dashboard) Expect a titled Sentry issue link after links are links by @BYK with @sentry-junior in [#3397](https://github.com/getsentry/junior/pull/3397)
- (github) Derive one next action per pull request by @BYK with @sentry-junior in [#3395](https://github.com/getsentry/junior/pull/3395)
- (tools) Add a static tool definitions registry by @BYK with @sentry-junior in [#3219](https://github.com/getsentry/junior/pull/3219)

## 0.301.0

Users gain memory-aware replies, safer previews, faster recovery, accessible transcripts, broader embeds, and more capable plugin testing.

### New Features ✨

Replies show memory chips; admins reopen warming; GitHub adds access-controlled previews and links; readOnlyHint-only MCP tools skip Guardian; plugins must add canView.

#### Dashboard

- Show a Turn's memories under its reply by @betegon with @sentry-junior in [#3309](https://github.com/getsentry/junior/pull/3309)
- Let admins turn cache warming back on after the breaker opens by @BYK with @sentry-junior in [#3375](https://github.com/getsentry/junior/pull/3375)

#### Github

- Load PR description images through the image proxy by @BYK with @sentry-junior in [#3370](https://github.com/getsentry/junior/pull/3370)
- Link GitHub references and accounts in Slack and the dashboard by @BYK with @sentry-junior in [#3343](https://github.com/getsentry/junior/pull/3343)

#### Other

- (guardian) Skip review of read-only auto tools by @dcramer with @sentry-junior in [#3332](https://github.com/getsentry/junior/pull/3332)
- (links) Require a canView access check on every link type by @BYK with @sentry-junior in [#3376](https://github.com/getsentry/junior/pull/3376)

### Bug Fixes 🐛

- (cache-warming) Pause warming for 30 minutes when the breaker opens by @BYK with @sentry-junior in [#3371](https://github.com/getsentry/junior/pull/3371)
- (dashboard) Hide transcript focus ring after a click by @betegon with @sentry-junior in [#3378](https://github.com/getsentry/junior/pull/3378)
- (deps) Upgrade @vercel/sandbox to 4.0.0 by @sentry-junior in [#3366](https://github.com/getsentry/junior/pull/3366)

### Internal Changes 🔧

- (objects) Replace the generated oEmbed list with a short hand-kept one by @BYK with @sentry-junior in [#3369](https://github.com/getsentry/junior/pull/3369)
- (testing) Share one Postgres harness for plugin packages by @sentry-junior in [#3144](https://github.com/getsentry/junior/pull/3144)

## 0.300.0

The release broadens file, attachment, image, review, tracing, linting, and meeting workflows while making execution, scheduling, and publishing more dependable.

### New Features ✨

Migrate removed Google tools to readGoogleFile; shared image paths require signed proxy; attachments, reviews, link cards, tracing, bot overrides, and linting improve.

#### Attachments

- Stream large Slack files instead of storing them by @thomasjiangcy with @sentry-junior in [#3339](https://github.com/getsentry/junior/pull/3339)
- Stream Slack files and loadAttachment, and raise the file cap to 250 MB by @thomasjiangcy with @sentry-junior in [#3336](https://github.com/getsentry/junior/pull/3336)

#### Dashboard

- Link Review item questions and answers with a reply line by @BYK with @sentry-junior in [#3359](https://github.com/getsentry/junior/pull/3359)
- Show a Review item answer as a reply, not a second card by @BYK with @sentry-junior in [#3341](https://github.com/getsentry/junior/pull/3341)

#### Google

- One read tool for Docs, Sheets and Slides by @BYK with @sentry-junior in [#3364](https://github.com/getsentry/junior/pull/3364)
- Resolve Docs and Calendar links as cards by @BYK with @sentry-junior in [#3313](https://github.com/getsentry/junior/pull/3313)

#### Objects

- Preview any web link with oEmbed and Open Graph by @sentry-junior in [#3356](https://github.com/getsentry/junior/pull/3356)
- Attach a linked object to the Conversation by @BYK with @sentry-junior in [#3349](https://github.com/getsentry/junior/pull/3349)
- Show a short summary on Doc and Calendar cards by @BYK with @sentry-junior in [#3342](https://github.com/getsentry/junior/pull/3342)

#### Telemetry

- Record gateway ids on direct completion spans by @BYK with @sentry-junior in [#3354](https://github.com/getsentry/junior/pull/3354)
- Record why a dispatch continuation stops by @thomasjiangcy with @sentry-junior in [#3324](https://github.com/getsentry/junior/pull/3324)

#### Other

- (config) Add botName option to createApp by @dcramer with @sentry-junior in [#3323](https://github.com/getsentry/junior/pull/3323)
- (images) One proxy for every external image by @BYK with @sentry-junior in [#3318](https://github.com/getsentry/junior/pull/3318)
- (lint) Check tool and param description length and field names by @dcramer with @sentry-junior in [#3327](https://github.com/getsentry/junior/pull/3327)

### Bug Fixes 🐛

Pi-aligned execution, unblocked scheduling, preserved dashboard choices, cleaner evals, quieter GitHub checks, updated Google and Slack attachment handling, and clearer prompt guidance.

- (agent) Adapt the step boundary to Pi 0.85.1 by @thomasjiangcy with @sentry-junior in [#3338](https://github.com/getsentry/junior/pull/3338)
- (automations) Fail the dispatch when its Conversation work stops by @thomasjiangcy with @sentry-junior in [#3276](https://github.com/getsentry/junior/pull/3276)
- (dashboard) Keep the saved details choice while a home send is pending by @sentry-junior in [#3346](https://github.com/getsentry/junior/pull/3346)
- (deps) Regenerate the lockfile for Pi 0.85.1 with zod and drizzle-orm aligned by @thomasjiangcy with @sentry-junior in [#3351](https://github.com/getsentry/junior/pull/3351)
- (evals) Reset the user cache before each eval by @thomasjiangcy with @sentry-junior in [#3355](https://github.com/getsentry/junior/pull/3355)
- (github) Stay silent while a draft's required checks are unfinished by @BYK with @sentry-junior in [#3363](https://github.com/getsentry/junior/pull/3363)
- (objects) Name readGoogleFile for an attached Google file by @sentry-junior in [#3365](https://github.com/getsentry/junior/pull/3365)
- (prompt) Steer calls that need no judgment into one codemode script by @thomasjiangcy with @sentry-junior in [#3326](https://github.com/getsentry/junior/pull/3326)
- (slack) Give video, audio, and other non-image files a loadAttachment pointer by @thomasjiangcy with @sentry-junior in [#3333](https://github.com/getsentry/junior/pull/3333)

### Internal Changes 🔧

Meeting rules rely on tool-result roles; release workflows use v3.3.0 and client-id; agent turns, skills, Pi compatibility, and permissions improve.

- (agent) Do step work in an awaited turn_end listener by @thomasjiangcy with @sentry-junior in [#3325](https://github.com/getsentry/junior/pull/3325)
- (agents) Let the agent decide which child agent updates to post by @dcramer with @sentry-junior in [#3292](https://github.com/getsentry/junior/pull/3292)
- (dashboard) Set the 14px root before load in the Linked work side test by @BYK with @sentry-junior in [#3321](https://github.com/getsentry/junior/pull/3321)
- (evals) Load a skill that a deploy adds after the first turn by @thomasjiangcy with @sentry-junior in [#3291](https://github.com/getsentry/junior/pull/3291)
- (google) Rely on the tool result role for meeting records by @dcramer with @sentry-junior in [#3328](https://github.com/getsentry/junior/pull/3328)
- (pi) Prepare Junior's Pi types and agent history for Pi 0.99.2 by @thomasjiangcy with @sentry-junior in [#3362](https://github.com/getsentry/junior/pull/3362)
- (release) Apply release token permissions with create-github-app-token v3 by @BYK with @sentry-junior in [#3340](https://github.com/getsentry/junior/pull/3340)

## 0.299.0

Junior expands what people can do, prevents several unsafe or confusing failures, and makes routine operations more consistent behind the scenes.

### New Features ✨

Use new agent search tools, configure uploads and Docs access, pass cursors, and expect restricted preview tokens and filtered GitHub/Drive behavior.

#### Agents

- Split searchAgents into listAgents and searchConversations by @dcramer with @sentry-junior in [#3300](https://github.com/getsentry/junior/pull/3300)
- Read child agent state without an Agent invocation row by @dcramer with @sentry-junior in [#3226](https://github.com/getsentry/junior/pull/3226)

#### Dashboard

- Upload web chat files straight to attachment storage by @BYK with @sentry-junior in [#3181](https://github.com/getsentry/junior/pull/3181)
- Follow a running Turn and show Tasks under the reply by @betegon with @sentry-junior in [#3301](https://github.com/getsentry/junior/pull/3301)
- Render links to known objects as cards by @BYK with @sentry-junior in [#3259](https://github.com/getsentry/junior/pull/3259)
- Send a personal token to a Preview that Junior made by @BYK with @sentry-junior in [#3251](https://github.com/getsentry/junior/pull/3251)
- Copy new API tokens and stop reusing one default name by @BYK with @sentry-junior in [#3249](https://github.com/getsentry/junior/pull/3249)
- Load more conversations as the list scrolls by @thomasjiangcy with @sentry-junior in [#2790](https://github.com/getsentry/junior/pull/2790)

#### Github

- Save a PR's public images as preview facts by @BYK with @sentry-junior in [#3295](https://github.com/getsentry/junior/pull/3295)
- Check PR descriptions with the decision model by @dcramer with @sentry-junior in [#3217](https://github.com/getsentry/junior/pull/3217)
- Request the requester's review and finish drafts by @BYK with @sentry-junior in [#3250](https://github.com/getsentry/junior/pull/3250)
- Return required checks and merge state from getPullRequest by @BYK with @sentry-junior in [#3254](https://github.com/getsentry/junior/pull/3254)

#### Google

- Create and edit Google Docs by @dcramer with @sentry-junior in [#3193](https://github.com/getsentry/junior/pull/3193)
- Search only files the requester could find by @dcramer with @sentry-junior in [#3208](https://github.com/getsentry/junior/pull/3208)

#### Objects

- Resolve Slack message links as cards by @BYK with @sentry-junior in [#3308](https://github.com/getsentry/junior/pull/3308)
- GitHub handles on person cards, cheaper link resolution by @BYK with @sentry-junior in [#3296](https://github.com/getsentry/junior/pull/3296)
- Resolve links to Conversations and people as cards by @BYK with @sentry-junior in [#3286](https://github.com/getsentry/junior/pull/3286)

#### Tools

- Rerank unclear tool search matches with the fast model by @dcramer with @sentry-junior in [#2904](https://github.com/getsentry/junior/pull/2904)
- Suggest close tool names when a call names an unknown tool by @thomasjiangcy with @sentry-junior in [#3268](https://github.com/getsentry/junior/pull/3268)

#### Other

- (cache-warming) Warm Automation endings that have pending work by @BYK with @sentry-junior in [#3293](https://github.com/getsentry/junior/pull/3293)
- (code) Store draft state on code changes by @BYK with @sentry-junior in [#3269](https://github.com/getsentry/junior/pull/3269)
- (codemode) Move script tools into Turn context by @thomasjiangcy with @sentry-junior in [#3244](https://github.com/getsentry/junior/pull/3244)
- (evals) Redeploy the test agent with new options between calls by @thomasjiangcy with @sentry-junior in [#3273](https://github.com/getsentry/junior/pull/3273)

### Bug Fixes 🐛

Stopping Turns preserves cancellation results, while dashboard, Slack, GitHub, prompt, evaluation, and telemetry handling become more accurate and safer.

#### Agent

- Do not report a stopped Turn as a failure by @MathurAditya724 with @sentry-junior in [#3278](https://github.com/getsentry/junior/pull/3278)
- Add AGENTS.md to a Turn only when it changed by @thomasjiangcy with @sentry-junior in [#3246](https://github.com/getsentry/junior/pull/3246)

#### Dashboard

- Fix three flaky dashboard e2e tests by @dcramer with @sentry-junior in [#3316](https://github.com/getsentry/junior/pull/3316)
- Open Linked work toward free space, fit chip icons at small font sizes by @BYK with @sentry-junior in [#3305](https://github.com/getsentry/junior/pull/3305)
- Drop focus ring after saving a rename by @betegon with @sentry-junior in [#3303](https://github.com/getsentry/junior/pull/3303)
- Fit tall images in the image preview and click to zoom by @betegon with @sentry-junior in [#3289](https://github.com/getsentry/junior/pull/3289)
- Show Quick question thinking after the question by @thomasjiangcy with @sentry-junior in [#3274](https://github.com/getsentry/junior/pull/3274)
- Full-width object and Review item cards with one look by @BYK with @sentry-junior in [#3267](https://github.com/getsentry/junior/pull/3267)
- Fix home summary counts, titles, and merge deltas by @betegon with @sentry-junior in [#3234](https://github.com/getsentry/junior/pull/3234)
- Keep the measured size of a transcript row that measured at its estimate by @BYK with @sentry-junior in [#3253](https://github.com/getsentry/junior/pull/3253)
- Drop a rejected live token and keep the Preview URL by @sentry-junior in [#3255](https://github.com/getsentry/junior/pull/3255)
- Size panels, breakpoints, and chart chips in rem by @BYK with @sentry-junior in [#3245](https://github.com/getsentry/junior/pull/3245)
- Show the Inbox for the mock viewer in a Preview by @BYK with @sentry-junior in [#3243](https://github.com/getsentry/junior/pull/3243)
- Cap the Linked work tooltip height and scroll it by @BYK with @sentry-junior in [#3237](https://github.com/getsentry/junior/pull/3237)
- Keep outline items at the pixel height the pointer maps to by @BYK with @sentry-junior in [#3238](https://github.com/getsentry/junior/pull/3238)
- Use the ghost variant for the Load more retry button by @BYK with @sentry-junior in [#3239](https://github.com/getsentry/junior/pull/3239)
- Set renotify only when a push has a tag by @MathurAditya724 with @sentry-junior in [#3232](https://github.com/getsentry/junior/pull/3232)

#### Evals

- Count tool calls made in Code Mode scripts by @thomasjiangcy with @sentry-junior in [#3275](https://github.com/getsentry/junior/pull/3275)
- Add the web author to fixture history instructions by @BYK with @sentry-junior in [#3256](https://github.com/getsentry/junior/pull/3256)

#### Github

- Parse PR image HTML and fill the facts limit by @sentry-junior in [#3302](https://github.com/getsentry/junior/pull/3302)
- Log GitHub outages in webhook handlers as warnings by @MathurAditya724 with @sentry-junior in [#3280](https://github.com/getsentry/junior/pull/3280)
- Fill code change titles for open pull requests by @betegon with @sentry-junior in [#3262](https://github.com/getsentry/junior/pull/3262)
- Return rejected pull request changes to the model by @MathurAditya724 with @sentry-junior in [#3277](https://github.com/getsentry/junior/pull/3277)
- Use the PR title as the Review item subject by @BYK with @sentry-junior in [#3270](https://github.com/getsentry/junior/pull/3270)
- Read draft checks from getPullRequest by @sentry-junior in [#3266](https://github.com/getsentry/junior/pull/3266)
- Find reconciled repositories by id by @BYK with @sentry-junior in [#3240](https://github.com/getsentry/junior/pull/3240)

#### Objects

- Name a person from any Identity when Slack has no name by @sentry-junior in [#3317](https://github.com/getsentry/junior/pull/3317)
- Require membership for Slack guests on message cards by @sentry-junior in [#3314](https://github.com/getsentry/junior/pull/3314)

#### Prompt

- Refresh capability sections when they change by @thomasjiangcy with @sentry-junior in [#3247](https://github.com/getsentry/junior/pull/3247)
- Name the author on web Turn instructions by @BYK and @jamieQ with @sentry-junior in [#3235](https://github.com/getsentry/junior/pull/3235)

#### Slack

- Move a busy conversation when its Run ends by @BYK with @sentry-junior in [#3306](https://github.com/getsentry/junior/pull/3306)
- Let anyone move a public conversation with Continue here by @BYK with @sentry-junior in [#3304](https://github.com/getsentry/junior/pull/3304)
- Drop public search hint from unknown channel errors by @MathurAditya724 with @sentry-junior in [#3287](https://github.com/getsentry/junior/pull/3287)
- Log expected processing reaction failures as warnings by @MathurAditya724 with @sentry-junior in [#3288](https://github.com/getsentry/junior/pull/3288)

#### Other

- (agents) Call noReply instead of a status after messaging a child by @BYK with @sentry-junior in [#3272](https://github.com/getsentry/junior/pull/3272)
- (ai) Keep model output out of captured structured output errors by @MathurAditya724 with @sentry-junior in [#3281](https://github.com/getsentry/junior/pull/3281)
- (automations) Run Slack channel automations on bot posts that have no user by @markatsentry and @dcramer with @sentry-junior in [#3213](https://github.com/getsentry/junior/pull/3213)
- (cache-warming) Warm after a child agent's reply and skip Automation final responses by @BYK with @sentry-junior in [#3290](https://github.com/getsentry/junior/pull/3290)
- (db) Report a failed background Neon connect as a warning by @BYK with @sentry-junior in [#3241](https://github.com/getsentry/junior/pull/3241)
- (guardian) Raise action review output budget to 8,000 tokens by @dcramer with @sentry-junior in [#3297](https://github.com/getsentry/junior/pull/3297)
- (images) Name editing in the images tool source description by @thomasjiangcy with @sentry-junior in [#3285](https://github.com/getsentry/junior/pull/3285)
- (nitro) Register the Junior server handler once by @MathurAditya724 with @sentry-junior in [#3282](https://github.com/getsentry/junior/pull/3282)
- (plugins) Do not report expected tool input errors from after-tool hooks by @MathurAditya724 with @sentry-junior in [#3283](https://github.com/getsentry/junior/pull/3283)
- (sandbox) Treat a dropped command stream socket as interrupted by @MathurAditya724 with @sentry-junior in [#3279](https://github.com/getsentry/junior/pull/3279)
- (test) Pin the clock in the versions API test by @thomasjiangcy with @sentry-junior in [#3265](https://github.com/getsentry/junior/pull/3265)

### Internal Changes 🔧

Internal work reduces child-agent loading, standardizes dashboard controls, validates GitHub queries, improves caching, and removes stale references without behavior changes.

- (agents) Batch the Conversation loop check when listing child agents by @BYK with @sentry-junior in [#3271](https://github.com/getsentry/junior/pull/3271)
- (dashboard) Finish the shadcn migration follow-ups by @MathurAditya724 with @sentry-junior in [#3215](https://github.com/getsentry/junior/pull/3215)
- (github) Validate GraphQL documents against GitHub's schema by @BYK with @sentry-junior in [#3233](https://github.com/getsentry/junior/pull/3233)
- (objects) Cache identities and extract objects once per message by @BYK with @sentry-junior in [#3310](https://github.com/getsentry/junior/pull/3310)
- Fix stale references in a build TODO and sandbox skill sources by @MathurAditya724 with @sentry-junior in [#3284](https://github.com/getsentry/junior/pull/3284)

## 0.298.0

Users can see dashboard information, update bot comments and reactions through GitHub, get clearer unsupported-tool errors, and avoid needless context compaction after runs.

### New Features ✨

- (dashboard) Show the agent type and fork of a child Conversation by @dcramer with @sentry-junior in [#3195](https://github.com/getsentry/junior/pull/3195)
- (github) Add tools to edit own issue comments and react to issues by @dingsdax with @sentry-junior in [#3204](https://github.com/getsentry/junior/pull/3204)

### Bug Fixes 🐛

#### Codemode

- Redirect every modelOnly tool from tool exposure by @sentry-junior in [#3230](https://github.com/getsentry/junior/pull/3230)
- Redirect catalog dispatcher calls from scripts by @thomasjiangcy with @sentry-junior in [#3229](https://github.com/getsentry/junior/pull/3229)

#### Other

- (agent) Skip compaction after a batch that ends the run by @thomasjiangcy with @sentry-junior in [#3227](https://github.com/getsentry/junior/pull/3227)

## 0.297.0

Junior expands messaging, automation, and monitoring while targeted fixes improve synchronization and delivery; an accessible demo and runtime cleanup support clearer use and upgrades.

### New Features ✨

Conversations, cache warming, automation navigation, archiving, private messaging, and pull-request monitoring gain broader capabilities.

#### Agents

- Run child Turns without an invocation on the Conversation loop by @dcramer with @sentry-junior in [#3206](https://github.com/getsentry/junior/pull/3206)
- Answer child Turns with reply, noReply and reportBlocked by @dcramer with @sentry-junior in [#3160](https://github.com/getsentry/junior/pull/3160)

#### Cache Warming

- Warm for a due timer, and give child agents and Review items their own segments by @BYK with @sentry-junior in [#3214](https://github.com/getsentry/junior/pull/3214)
- Warm after reportBlocked Turns by @BYK with @sentry-junior in [#3211](https://github.com/getsentry/junior/pull/3211)
- Raise the snapshot image limit to 32 MiB by @BYK with @sentry-junior in [#3209](https://github.com/getsentry/junior/pull/3209)

#### Dashboard

- Open Automation runs in place in the conversation drawer by @dcramer with @sentry-junior in [#3198](https://github.com/getsentry/junior/pull/3198)
- Archive Threads from their sidebar row by @dcramer with @sentry-junior in [#3192](https://github.com/getsentry/junior/pull/3192)

#### Other

- (access) Let private Conversations at one Destination reach each other by @dcramer with @sentry-junior in [#3052](https://github.com/getsentry/junior/pull/3052)
- (code) Sort the home open list by PR activity by @betegon with @sentry-junior in [#3185](https://github.com/getsentry/junior/pull/3185)
- (github) Watch pull requests that Junior creates by default by @sentry-junior in [#3225](https://github.com/getsentry/junior/pull/3225)

### Bug Fixes 🐛

GitHub synchronization, review handling, dashboard performance, self-update waits, caching, and Slack delivery receive targeted fixes.

#### Github

- Reconcile open pull requests and keep closes without timestamps by @BYK with @sentry-junior in [#3216](https://github.com/getsentry/junior/pull/3216)
- Credit other people by GitHub login in PRs and issues by @BYK with @sentry-junior in [#3221](https://github.com/getsentry/junior/pull/3221)
- Link the dashboard session in footers outside Slack by @szokeasaurusrex with @sentry-junior in [#3196](https://github.com/getsentry/junior/pull/3196)

#### Other

- (cache-warming) Warm after a child agent's noReply or reportBlocked by @BYK with @sentry-junior in [#3218](https://github.com/getsentry/junior/pull/3218)
- (dashboard) Stop Automation search re-rendering every row on each keystroke by @dcramer with @sentry-junior in [#3199](https://github.com/getsentry/junior/pull/3199)
- (db) Report idle Neon client errors as readable warnings by @BYK with @sentry-junior in [#3220](https://github.com/getsentry/junior/pull/3220)
- (guardian) Let Junior answer and fix review feedback on its own PRs by @dcramer with @sentry-junior in [#3223](https://github.com/getsentry/junior/pull/3223)
- (plugins) Cache settled plugin event cost buckets by @BYK with @sentry-junior in [#3203](https://github.com/getsentry/junior/pull/3203)
- (review-items) Record a dismiss without starting a Turn by @dcramer with @sentry-junior in [#3201](https://github.com/getsentry/junior/pull/3201)
- (self-update) End a wait Turn with noReply in every run by @sentry-junior in [#3191](https://github.com/getsentry/junior/pull/3191)
- (slack) Claim a Slack thread when a Conversation starts in it by @BYK with @sentry-junior in [#3212](https://github.com/getsentry/junior/pull/3212)

### Documentation 📚

- (site) Embed the demo video on the homepage by @dcramer with @sentry-junior in [#3224](https://github.com/getsentry/junior/pull/3224)

### Internal Changes 🔧

Conversation read-state presentation, obsolete Board infrastructure, review refresh scope, and forked-agent representation are streamlined.

#### Dashboard

- Remove the unread indicator and Mark as unread by @dcramer with @sentry-junior in [#3197](https://github.com/getsentry/junior/pull/3197)
- Remove the Board experiment by @dcramer with @sentry-junior in [#3200](https://github.com/getsentry/junior/pull/3200)
- Refresh only the open Conversation's Review items on a detail change by @BYK with @sentry-junior in [#3184](https://github.com/getsentry/junior/pull/3184)

#### Other

- (agents) Make fork a spawnAgent attribute, not an agent type by @dcramer with @sentry-junior in [#3194](https://github.com/getsentry/junior/pull/3194)

## 0.296.0

Junior now warms eligible caches, clarifies automation and telemetry, strengthens authorization, improves diagnostics and maintenance, and requires one type-name update.

### New Features ✨

Cache warming, dashboard insights, automation outcomes, compaction timing, and precise GraphQL authorization improve operations.

#### Cache Warming

- Cap the image data of a snapshot by @BYK with @sentry-junior in [#3179](https://github.com/getsentry/junior/pull/3179)
- Warm after a Turn that ends with noReply by @BYK with @sentry-junior in [#3162](https://github.com/getsentry/junior/pull/3162)
- Store snapshot images by content hash by @BYK with @sentry-junior in [#3161](https://github.com/getsentry/junior/pull/3161)

#### Dashboard

- Show your week under the home composer by @betegon with @sentry-junior in [#3171](https://github.com/getsentry/junior/pull/3171)
- Show live data in a Preview with a personal token by @BYK with @sentry-junior in [#3180](https://github.com/getsentry/junior/pull/3180)
- Chart cost per outcome on the System page by @BYK with @sentry-junior in [#3177](https://github.com/getsentry/junior/pull/3177)
- Polish Automations filters, order, and details by @dcramer with @sentry-junior in [#3134](https://github.com/getsentry/junior/pull/3134)

#### Other

- (automations) Answer Automation runs with reply, noReply and reportBlocked by @dcramer with @sentry-junior in [#3145](https://github.com/getsentry/junior/pull/3145)
- (compaction) Start background summaries at 85% of the threshold by @thomasjiangcy with @sentry-junior in [#3158](https://github.com/getsentry/junior/pull/3158)
- (egress) Read GraphQL operations for grant hooks by @sentry-junior in [#3146](https://github.com/getsentry/junior/pull/3146)

### Bug Fixes 🐛

Delegations, skill search, Neon diagnostics, PR stacking, self-updates, skill invocation, and post-compaction telemetry now behave correctly.

- (agents) Call noReply instead of a status after delegating by @BYK with @sentry-junior in [#3187](https://github.com/getsentry/junior/pull/3187)
- (dashboard) Clear skill search when a pick closes the picker by @sentry-junior in [#3138](https://github.com/getsentry/junior/pull/3138)
- (db) Report the reason for a failed Neon WebSocket connect by @BYK with @sentry-junior in [#3166](https://github.com/getsentry/junior/pull/3166)
- (github) Do not stack pull requests from the trunk or on looping base branches by @adinauer and @thomasjiangcy with @sentry-junior in [#3153](https://github.com/getsentry/junior/pull/3153)
- (self-update) Wait 15 minutes between npm availability checks by @dcramer with @sentry-junior in [#3148](https://github.com/getsentry/junior/pull/3148)
- (skills) Parse $skill at the start of an Automation instruction by @dcramer with @sentry-junior in [#3188](https://github.com/getsentry/junior/pull/3188)
- (telemetry) Record the input after a compaction on the next gen_ai.chat span by @thomasjiangcy with @sentry-junior in [#3154](https://github.com/getsentry/junior/pull/3154)

### Documentation 📚

- (telemetry) Trim TELEMETRY.md to an index and core recipes by @dcramer with @sentry-junior in [#3157](https://github.com/getsentry/junior/pull/3157)

### Internal Changes 🔧

Dashboard controls, database cleanup, API polling, telemetry logging, and conversation-state naming receive focused internal updates.

#### Dashboard

- Use shadcn DropdownMenu for conversation and profile menus by @MathurAditya724 with @sentry-junior in [#3175](https://github.com/getsentry/junior/pull/3175)
- Use the full shadcn Field for fieldsets and choice rows by @MathurAditya724 with @sentry-junior in [#3176](https://github.com/getsentry/junior/pull/3176)
- Add Alert and Button variants and drop hand-styled buttons by @MathurAditya724 with @sentry-junior in [#3173](https://github.com/getsentry/junior/pull/3173)
- Skip the activity of running Threads in the feed token by @BYK with @sentry-junior in [#3167](https://github.com/getsentry/junior/pull/3167)

#### Db

- Drop legacy origin columns and awaiting_resume status by @dcramer with @sentry-junior in [#3190](https://github.com/getsentry/junior/pull/3190)
- Move raw SQL statements to the Drizzle query builder by @sentry-junior in [#3183](https://github.com/getsentry/junior/pull/3183)
- Keep idle Neon pool clients for 5 minutes by @BYK with @sentry-junior in [#3163](https://github.com/getsentry/junior/pull/3163)

#### Other

- (api) Read the agent tree only for a full detail by @BYK with @sentry-junior in [#3182](https://github.com/getsentry/junior/pull/3182)
- (compaction) Remove the background summary request log by @thomasjiangcy with @sentry-junior in [#3156](https://github.com/getsentry/junior/pull/3156)
- (task-execution) Rename Redis Conversation to ConversationExecutionState by @dcramer with @sentry-junior in [#3189](https://github.com/getsentry/junior/pull/3189)

## 0.295.0

Junior now protects credentials, strengthens automation and review workflows, documents safer deployment, and hardens testing and CI while requiring deployment preparation.

### Breaking Changes 🛠

- (credentials) Encrypt stored credentials at rest by @dcramer with @sentry-junior in [#3109](https://github.com/getsentry/junior/pull/3109)

### New Features ✨

Automations, dashboard ordering, audit visibility, GitHub protection, and model metrics improve; stop configuring removed audit-tools and invoke $self-update explicitly.

#### Automations

- Default new Automations to system credentials by @dcramer with @sentry-junior in [#3118](https://github.com/getsentry/junior/pull/3118)
- Store Automation runs as automation Conversations by @dcramer with @sentry-junior in [#3125](https://github.com/getsentry/junior/pull/3125)

#### Dashboard

- Show skill text from every $skill-name reference by @dcramer with @sentry-junior in [#3131](https://github.com/getsentry/junior/pull/3131)
- Keep the conversation list order stable by @BYK with @sentry-junior in [#3047](https://github.com/getsentry/junior/pull/3047)

#### Other

- (cache-warming) Stop warming after the system prompt changes by @BYK with @sentry-junior in [#3099](https://github.com/getsentry/junior/pull/3099)
- (conversations) Show each feed row's latest Brief by @BYK with @sentry-junior in [#3121](https://github.com/getsentry/junior/pull/3121)
- (egress) Audit every egress decision and MCP tool call by @dcramer with @sentry-junior in [#3108](https://github.com/getsentry/junior/pull/3108)
- (github) Refuse Git pushes to the default branch by @sentry-junior in [#3111](https://github.com/getsentry/junior/pull/3111)
- (maintenance) Make self-update skill manual-only by @dcramer with @sentry-junior in [#3123](https://github.com/getsentry/junior/pull/3123)
- (telemetry) Add per-call prompt cache hit ratio to model spans by @dcramer with @sentry-junior in [#3127](https://github.com/getsentry/junior/pull/3127)

### Bug Fixes 🐛

Legacy Automations recover, creation rules tighten, search and review queues improve, and pull-request feedback now covers more review activity.

#### Automations

- Repair Automation tasks the old runtime wrote after 0096 by @dcramer with @sentry-junior in [#3143](https://github.com/getsentry/junior/pull/3143)
- Stop writing delivery into automation instructions by @dcramer with @sentry-junior in [#3135](https://github.com/getsentry/junior/pull/3135)

#### Dashboard

- Rank skill name matches first and highlight search hits by @dcramer with @sentry-junior in [#3132](https://github.com/getsentry/junior/pull/3132)
- Show only Review items that wait on you in Needs you by @BYK and @dcramer with @sentry-junior in [#3046](https://github.com/getsentry/junior/pull/3046)

#### Other

- (github) React to pull request review bodies by @dcramer with @sentry-junior in [#3126](https://github.com/getsentry/junior/pull/3126)
- (self-update) Open update PRs ready for review by @dcramer with @sentry-junior in [#3130](https://github.com/getsentry/junior/pull/3130)

### Documentation 📚

- (policies) Keep a breach in the system where it happened by @dcramer with @sentry-junior in [#3137](https://github.com/getsentry/junior/pull/3137)

### Internal Changes 🔧

GitHub tests now share a Postgres harness with worker database copies and reset helpers, and comment reactions use one flow with REST for ordinary comments and GraphQL for review bodies; output no longer includes reaction_id. CI pins external actions to commit SHAs, requires zizmor 1.32.0 workflow checks, disables checkout credential persistence except the release workflow, and centralizes secret reads. The secret rules cover the encryption keys and Junior signing secrets.

#### Github

- Run GitHub plugin tests on the shared Postgres harness by @dcramer with @sentry-junior in [#3129](https://github.com/getsentry/junior/pull/3129)
- Share one feedback reaction flow for every comment kind by @dcramer with @sentry-junior in [#3136](https://github.com/getsentry/junior/pull/3136)

#### Security

- Pin actions to SHAs and lint workflows with zizmor by @dcramer with @sentry-junior in [#3140](https://github.com/getsentry/junior/pull/3140)
- Cover encryption keys in the secret env rule by @sentry-junior in [#3142](https://github.com/getsentry/junior/pull/3142)
- Read signing and encryption secrets in one module by @dcramer with @sentry-junior in [#3141](https://github.com/getsentry/junior/pull/3141)

## 0.294.0

Users gain richer review analytics and automation support, fewer refusal and caching issues, while migration execution becomes safer and policy coverage expands.

### New Features ✨

Interactive review questions and reply-time analytics expand dashboards; cache warming better balances conversation data and supports automation-kind inputs.

#### Dashboard

- Ask Review item questions in the composer by @BYK and @dcramer with @sentry-junior in [#3037](https://github.com/getsentry/junior/pull/3037)
- Show cache warming reply time segments by @BYK with @sentry-junior in [#3076](https://github.com/getsentry/junior/pull/3076)

#### Other

- (cache-warming) Give a Conversation's own gaps less weight by @BYK with @sentry-junior in [#3102](https://github.com/getsentry/junior/pull/3102)
- (conversations) Accept automation Conversation kind by @dcramer with @sentry-junior in [#3091](https://github.com/getsentry/junior/pull/3091)

### Bug Fixes 🐛

Refusals gain fallback; removed temperature uses defaults for configured non-reasoning models; cache, menus, Slack traces improve; upgrades build indexes per migration.

#### Ai

- Treat provider refusals as content policy blocks by @dcramer with @sentry-junior in [#3117](https://github.com/getsentry/junior/pull/3117)
- Stop sending temperature to models by @dcramer with @sentry-junior in [#3116](https://github.com/getsentry/junior/pull/3116)

#### Other

- (cache-warming) Expire the completed gap backfill after 30 days by @BYK with @sentry-junior in [#3110](https://github.com/getsentry/junior/pull/3110)
- (dashboard) Show the same rows in the conversation menu and the row menu by @BYK with @sentry-junior in [#3081](https://github.com/getsentry/junior/pull/3081)
- (db) Build marked indexes just before their migration runs by @BYK with @sentry-junior in [#3105](https://github.com/getsentry/junior/pull/3105)
- (slack) Do not log expected reaction errors as Slack action failures by @dcramer with @sentry-junior in [#3114](https://github.com/getsentry/junior/pull/3114)

### Internal Changes 🔧

- (db) Run concurrent index migrations outside a transaction by @BYK with @sentry-junior in [#3113](https://github.com/getsentry/junior/pull/3113)
- (guardian) Add snapshots from sampled production reviews by @dcramer with @sentry-junior in [#2697](https://github.com/getsentry/junior/pull/2697)

## 0.293.0

Junior users get clearer automation control, steadier dashboard behavior, richer integrations, accurate activity data, and a required Sentry CLI setup.

### New Features ✨

Automations gain monitoring, skill-based tasks, richer GitHub triggers, conflict checks, and smarter cache warming.

#### Automations

- Attention-first Automations landing and details page by @dcramer with @sentry-junior in [#3098](https://github.com/getsentry/junior/pull/3098)
- Run a skill instead of a written instruction by @dcramer with @sentry-junior in [#3096](https://github.com/getsentry/junior/pull/3096)

#### Github

- Filter issue.updated by change, label, and sender by @dingsdax with @sentry-junior in [#3083](https://github.com/getsentry/junior/pull/3083)
- Check for merge conflicts after a push to the base branch by @BYK with @sentry-junior in [#3013](https://github.com/getsentry/junior/pull/3013)
- Publish issue.updated for issue edits, labels, assignees, and milestones by @dcramer with @sentry-junior in [#2621](https://github.com/getsentry/junior/pull/2621)

#### Other

- (cache-warming) Give thin gap segments a parent prior by @BYK with @sentry-junior in [#3095](https://github.com/getsentry/junior/pull/3095)

### Bug Fixes 🐛

Dashboard interactions, Slack selection, skill parsing, linting, and telemetry now behave more predictably.

#### Dashboard

- Point at the outline item under a still pointer on scroll by @betegon with @sentry-junior in [#3068](https://github.com/getsentry/junior/pull/3068)
- Submit Continue in Slack on Enter and show the Slack mark by @BYK with @sentry-junior in [#3078](https://github.com/getsentry/junior/pull/3078)

#### Other

- (github) Use namespace zod import in issue-update webhook by @dcramer with @sentry-junior in [#3092](https://github.com/getsentry/junior/pull/3092)
- (skills) Make $name the canonical skill reference by @dcramer with @sentry-junior in [#3094](https://github.com/getsentry/junior/pull/3094)
- (telemetry) Record tool batches on the invoke_agent span by @thomasjiangcy with @sentry-junior in [#3086](https://github.com/getsentry/junior/pull/3086)

### Internal Changes 🔧

Dashboard activity and spend stay accurate, conversation behavior is centralized, pools remain available, and Sentry setup moves to the CLI.

#### Dashboard

- Move the spend token only on cost by @BYK with @sentry-junior in [#3080](https://github.com/getsentry/junior/pull/3080)
- Skip the activity of running rows in the feed token by @BYK with @sentry-junior in [#3093](https://github.com/getsentry/junior/pull/3093)

#### Other

- (conversations) Route per-kind behavior through turnBehavior by @dcramer with @sentry-junior in [#3059](https://github.com/getsentry/junior/pull/3059)
- (db) Reopen a Neon pool client when the last one closes by @BYK with @sentry-junior in [#3082](https://github.com/getsentry/junior/pull/3082)
- (mcp) Use the Sentry CLI stdio server for Sentry MCP by @dcramer with @sentry-junior in [#3097](https://github.com/getsentry/junior/pull/3097)

## 0.292.0

### New Features ✨

- (dashboard) Load more home conversations on scroll by @betegon with @sentry-junior in [#3073](https://github.com/getsentry/junior/pull/3073)

### Bug Fixes 🐛

- (identities) Repair Slack Identities linked by dashboard posts by @BYK with @sentry-junior in [#3072](https://github.com/getsentry/junior/pull/3072)

### Internal Changes 🔧

- (conversations) Share one filter for listed Conversations by @thomasjiangcy with @sentry-junior in [#3071](https://github.com/getsentry/junior/pull/3071)

## 0.291.0

Migrations now avoid prolonged lock waits, flag risky SQL earlier, preserve authorization visibility, explain failures, improve dashboards, and accept marked-index lint breakpoints.

### New Features ✨

- (db) Bound migration lock waits and reject migrations that block the app by @BYK with @sentry-junior in [#3070](https://github.com/getsentry/junior/pull/3070)

### Bug Fixes 🐛

Authorization waits stay visible, command failures reveal causes, dashboards handle crowded statuses, and migration linting accepts marked-index breakpoints.

#### Conversations

- Keep conversations that wait on an authorization out of auto-archive by @BYK with @sentry-junior in [#3063](https://github.com/getsentry/junior/pull/3063)
- Save the root Actor Identity only on the first write by @szokeasaurusrex with @sentry-junior in [#3066](https://github.com/getsentry/junior/pull/3066)

#### Other

- (cli) Print the error cause when a junior command fails by @mwarkentin with @sentry-junior in [#3069](https://github.com/getsentry/junior/pull/3069)
- (dashboard) Cap status icons in linked work chips by @BYK with @sentry-junior in [#3064](https://github.com/getsentry/junior/pull/3064)
- (lint) Accept a statement breakpoint after a marked index by @sentry-junior in [#3074](https://github.com/getsentry/junior/pull/3074)

## 0.290.0

### Bug Fixes 🐛

- (db) Run each pending migration in its own transaction by @thomasjiangcy with @sentry-junior in [#3067](https://github.com/getsentry/junior/pull/3067)

### Internal Changes 🔧

- (cache-warming) Use a flat 45 second warmup margin by @BYK with @sentry-junior in [#3061](https://github.com/getsentry/junior/pull/3061)

## 0.289.0

Users gain safer agent controls, clearer dashboards, improved mobile and messaging behavior, faster data handling, and must remove retired dictation settings.

### New Features ✨

Agent runs gain structured no-reply controls, cache warming observability, shareable dashboard navigation, and Slack thread automation matching.

#### Agent

- Replace no-reply markers with a noReply tool by @dcramer with @sentry-junior in [#3039](https://github.com/getsentry/junior/pull/3039)
- Steer discrete work items and thread requests to Threads by @dcramer with @sentry-junior in [#3038](https://github.com/getsentry/junior/pull/3038)

#### Cache Warming

- Segment reply gaps by plugin work and archive state by @BYK with @sentry-junior in [#3041](https://github.com/getsentry/junior/pull/3041)
- Add warmup and backfill spans by @BYK with @sentry-junior in [#3029](https://github.com/getsentry/junior/pull/3029)

#### Dashboard

- Add link anchors to dashboard sections by @BYK with @sentry-junior in [#3012](https://github.com/getsentry/junior/pull/3012)
- Show a new Conversation at once on send from home by @betegon with @sentry-junior in [#2847](https://github.com/getsentry/junior/pull/2847)

#### Other

- (automations) Let Slack channel-message automations opt into thread replies by @mwarkentin with @sentry-junior in [#3056](https://github.com/getsentry/junior/pull/3056)
- Detach a conversation from Slack in the dashboard menu and API by @dcramer with @sentry-junior in [#3050](https://github.com/getsentry/junior/pull/3050)

### Bug Fixes 🐛

Mobile dashboard interactions improve, while conversation posting, GitHub redirects, notifications, review ownership, and Slack input attribution follow safer rules.

#### Dashboard

- Fix drawer header layout on phones by @thomasjiangcy with @sentry-junior in [#3053](https://github.com/getsentry/junior/pull/3053)
- Show Conversation chrome on mobile while a home send is pending by @betegon with @sentry-junior in [#3022](https://github.com/getsentry/junior/pull/3022)

#### Other

- (agents) Show a child's Event input as an Event row by @BYK with @sentry-junior in [#3014](https://github.com/getsentry/junior/pull/3014)
- (conversations) Let signed-in people join public conversations from the dashboard by @BYK with @sentry-junior in [#3045](https://github.com/getsentry/junior/pull/3045)
- (github) Follow GitHub API redirects for transferred issues by @BYK with @sentry-junior in [#3048](https://github.com/getsentry/junior/pull/3048)
- (notifications) Skip push notifications for quiet and no-reply Turns by @BYK with @sentry-junior in [#3033](https://github.com/getsentry/junior/pull/3033)
- (review-items) Assign the Owner when a Turn without a person asks by @BYK with @sentry-junior in [#3015](https://github.com/getsentry/junior/pull/3015)
- (slack) Keep each Turn to one Actor and Source by @dcramer with @sentry-junior in [#2965](https://github.com/getsentry/junior/pull/2965)

### Internal Changes 🔧

Feed and mobile layouts improve alongside participant-based access, faster database overflow handling, actor metrics, and consolidated Slack lifecycle code.

#### Dashboard

- Record which feed-row input moves the feed token by @BYK with @sentry-junior in [#3024](https://github.com/getsentry/junior/pull/3024)
- Dock the composer and compact the cards on the mobile home by @betegon with @sentry-junior in [#2755](https://github.com/getsentry/junior/pull/2755)
- Share the transcript column and details default by @betegon with @sentry-junior in [#2947](https://github.com/getsentry/junior/pull/2947)

#### Other

- (api) Keep the active feed plan driven by member roots by @BYK with @sentry-junior in [#2996](https://github.com/getsentry/junior/pull/2996)
- (conversations) Replace the Conversation Owner with Participants by @dcramer with @sentry-junior in [#3021](https://github.com/getsentry/junior/pull/3021)
- (db) Grow the Neon pool after a query overflows to HTTP by @BYK with @sentry-junior in [#3025](https://github.com/getsentry/junior/pull/3025)
- (docs) Use "final response" for the message that ends a Turn by @dcramer with @sentry-junior in [#3054](https://github.com/getsentry/junior/pull/3054)
- (people) Attribute spend to the Turn Actor by @dcramer with @sentry-junior in [#3023](https://github.com/getsentry/junior/pull/3023)
- (slack) Replace the Slack reply flags with one run state by @sentry-junior in [#2958](https://github.com/getsentry/junior/pull/2958)

### Other

- revert: Remove dashboard dictation (#2853) by @betegon with @sentry-junior in [#3019](https://github.com/getsentry/junior/pull/3019)

## 0.288.0

Users get faster caching, richer dashboards, clearer conversation history, better notifications, more reliable workspace access, and streamlined delivery, database use, automation, and task execution.

### New Features ✨

Users gain faster cache warming, richer dashboard previews and navigation, telemetry, titled conversations, and Slack-aware notifications and links.

#### Cache Warming

- Backfill reply gaps from stored Turns by @BYK with @sentry-junior in [#2944](https://github.com/getsentry/junior/pull/2944)
- Warm the prompt cache while a tool runs by @BYK with @sentry-junior in [#2923](https://github.com/getsentry/junior/pull/2923)
- Keep the prompt cache of idle Conversations warm by @BYK and @thomasjiangcy with @sentry-junior in [#2485](https://github.com/getsentry/junior/pull/2485)

#### Dashboard

- Remember whether conversation details are open by @betegon with @sentry-junior in [#2949](https://github.com/getsentry/junior/pull/2949)
- Hide sidebar scrollbars until you scroll by @betegon with @sentry-junior in [#3001](https://github.com/getsentry/junior/pull/3001)
- Preview text file attachments in a drawer by @thomasjiangcy with @sentry-junior in [#3008](https://github.com/getsentry/junior/pull/3008)
- Let viewers choose desktop navigation by @betegon with @sentry-junior in [#2848](https://github.com/getsentry/junior/pull/2848)
- Add dictation to the composer by @betegon with @sentry-junior in [#2853](https://github.com/getsentry/junior/pull/2853)
- Rename to push notifications and offer them once by @BYK with @sentry-junior in [#3004](https://github.com/getsentry/junior/pull/3004)
- Show every person message in the conversation outline by @betegon with @sentry-junior in [#2937](https://github.com/getsentry/junior/pull/2937)
- Add a hidden Board of Conversation work at /board by @dcramer with @sentry-junior in [#2952](https://github.com/getsentry/junior/pull/2952)
- Attribute compaction summary costs in the usage breakdown by @dcramer with @sentry-junior in [#2925](https://github.com/getsentry/junior/pull/2925)

#### Telemetry

- Record tool batches, bash wait time, and missed auth signals by @thomasjiangcy with @sentry-junior in [#3002](https://github.com/getsentry/junior/pull/3002)
- Record image counts and estimates on model requests by @sentry-junior in [#2975](https://github.com/getsentry/junior/pull/2975)
- Record cache prefix hashes of the provider request on model calls by @thomasjiangcy with @sentry-junior in [#2972](https://github.com/getsentry/junior/pull/2972)

#### Other

- (agents) Save the spawnAgent title as the child Conversation title by @dcramer with @sentry-junior in [#2954](https://github.com/getsentry/junior/pull/2954)
- (conversations) Take an optional title when any Conversation starts by @dcramer with @sentry-junior in [#2967](https://github.com/getsentry/junior/pull/2967)
- (notifications) Follow the Slack notification schedule for push notifications by @BYK with @sentry-junior in [#3009](https://github.com/getsentry/junior/pull/3009)
- (slack) Continue dashboard conversations from shared links by @BYK with @sentry-junior in [#2826](https://github.com/getsentry/junior/pull/2826)

### Bug Fixes 🐛

Fixes improve compaction, conversation provenance, responsive dashboard behavior, connection reuse, GitHub guidance, memory permissions, and workspace tool access.

#### Compaction

- Count background attempts without loading the full history by @BYK with @sentry-junior in [#2984](https://github.com/getsentry/junior/pull/2984)
- Estimate Claude image tokens from image size by @thomasjiangcy with @sentry-junior in [#2974](https://github.com/getsentry/junior/pull/2974)

#### Conversations

- Keep committed provenance when a redelivered Turn saves its input again by @BYK with @sentry-junior in [#2941](https://github.com/getsentry/junior/pull/2941)
- Dedupe MCP and authorization records by idempotency key by @BYK with @sentry-junior in [#2988](https://github.com/getsentry/junior/pull/2988)
- Read only row selectors when copying a fork by @BYK with @sentry-junior in [#2986](https://github.com/getsentry/junior/pull/2986)
- End a request that waits for sign-in on every stop by @dcramer with @sentry-junior in [#2960](https://github.com/getsentry/junior/pull/2960)

#### Dashboard

- Use the mobile layout on landscape phones by @betegon with @sentry-junior in [#3010](https://github.com/getsentry/junior/pull/3010)
- Scroll the Workspaces list with the mouse wheel by @lcian with @sentry-junior in [#2839](https://github.com/getsentry/junior/pull/2839)

#### Other

- (db) Count Neon pool acquires in the same step as pg-pool by @BYK with @sentry-junior in [#3011](https://github.com/getsentry/junior/pull/3011)
- (github) Stop checking for a stack on every pull request merge by @thomasjiangcy with @sentry-junior in [#2969](https://github.com/getsentry/junior/pull/2969)
- (memory) Keep memory write tools in every Turn and disable them by visibility by @thomasjiangcy with @sentry-junior in [#2953](https://github.com/getsentry/junior/pull/2953)
- (workspaces) Keep switchWorkspace out of scripts and the tool catalog by @thomasjiangcy with @sentry-junior in [#2995](https://github.com/getsentry/junior/pull/2995)

### Internal Changes 🔧

Internal work streamlines conversation reads and caching, dashboard delivery, database access, API consistency, automation, and task execution.

#### Conversations

- Find child agents by parent in subtree reads by @BYK with @sentry-junior in [#3005](https://github.com/getsentry/junior/pull/3005)
- Load the history version containing a seq in one query by @BYK with @sentry-junior in [#2999](https://github.com/getsentry/junior/pull/2999)
- Load the current history version and its events in one query by @BYK with @sentry-junior in [#2992](https://github.com/getsentry/junior/pull/2992)
- Commit checkpoints against the projection their Turn record read by @BYK with @sentry-junior in [#2990](https://github.com/getsentry/junior/pull/2990)

#### Dashboard

- Cache model usage sums per Conversation by @BYK with @sentry-junior in [#3006](https://github.com/getsentry/junior/pull/3006)
- Keep icon, Base UI, and workspace code out of the vendor chunk by @BYK with @sentry-junior in [#2993](https://github.com/getsentry/junior/pull/2993)
- Move the feed token only on what a live Turn shows by @BYK with @sentry-junior in [#2994](https://github.com/getsentry/junior/pull/2994)

#### Db

- Send Neon pool overflow queries over HTTP by @BYK with @sentry-junior in [#3003](https://github.com/getsentry/junior/pull/3003)
- Index Guardian review stats by time by @BYK with @sentry-junior in [#3000](https://github.com/getsentry/junior/pull/3000)

#### Other

- (api) Read the detail record and unread with the state by @BYK with @sentry-junior in [#2991](https://github.com/getsentry/junior/pull/2991)
- (codemode) Name direct tools instead of declaring them again by @thomasjiangcy with @sentry-junior in [#2997](https://github.com/getsentry/junior/pull/2997)
- (compaction) Count tokens in one place by @thomasjiangcy with @sentry-junior in [#2973](https://github.com/getsentry/junior/pull/2973)
- (evals) Forget saved Slack photos with each test's Identities by @dcramer with @sentry-junior in [#2971](https://github.com/getsentry/junior/pull/2971)
- (events) Match concurrent event automation checks in one read by @BYK with @sentry-junior in [#2989](https://github.com/getsentry/junior/pull/2989)
- (task-execution) One runnable check and no Conversation status repair by @dcramer with @sentry-junior in [#2959](https://github.com/getsentry/junior/pull/2959)

## 0.287.0

Junior expands user-facing workflows, resolves sharing and integration failures, and improves automation status handling and evaluation coverage for broader operation.

### New Features ✨

Threads, subscriptions, attribution, dashboards, Guardian reviews, and browser previews expand Junior’s capabilities.

- (agents) Let a parent spawn a Thread by @dcramer with @sentry-junior in [#2931](https://github.com/getsentry/junior/pull/2931)
- (conversations) Let a participant unsubscribe from a conversation by @dcramer with @sentry-junior in [#2939](https://github.com/getsentry/junior/pull/2939)
- (core) Attribute the cost of every core model call by @dcramer with @sentry-junior in [#2926](https://github.com/getsentry/junior/pull/2926)
- (dashboard) Show Thread breadcrumbs, transcript cards and status by @dcramer with @sentry-junior in [#2933](https://github.com/getsentry/junior/pull/2933)
- (guardian) Review every Run against its own Conversation by @dcramer with @sentry-junior in [#2910](https://github.com/getsentry/junior/pull/2910)
- (sandbox) Share previews of browser-facing work without being asked by @betegon with @sentry-junior in [#2835](https://github.com/getsentry/junior/pull/2835)

### Bug Fixes 🐛

Compaction avoids failures, Slack navigation improves, and conversation sharing, authorization, Guardian, and Turn handling are corrected.

#### Compaction

- Estimate Claude requests at measured token density by @BYK with @sentry-junior in [#2936](https://github.com/getsentry/junior/pull/2936)
- Skip the summary when the kept context alone is at the input limit by @dcramer with @sentry-junior in [#2934](https://github.com/getsentry/junior/pull/2934)

#### Dashboard

- Search channels in Continue in Slack by @BYK with @sentry-junior in [#2943](https://github.com/getsentry/junior/pull/2943)
- Focus the reply box after a command palette switch by @BYK with @sentry-junior in [#2928](https://github.com/getsentry/junior/pull/2928)

#### Other

- (access) Let any Conversation read public Conversations by @dcramer with @sentry-junior in [#2929](https://github.com/getsentry/junior/pull/2929)
- (conversations) Load only MCP connection events at turn start by @BYK with @sentry-junior in [#2940](https://github.com/getsentry/junior/pull/2940)
- (guardian) Don't show a tool call as already run while Guardian checks it by @dcramer with @sentry-junior in [#2935](https://github.com/getsentry/junior/pull/2935)
- (mcp) Send a new sign-in link when the old attempt is gone by @dcramer with @sentry-junior in [#2932](https://github.com/getsentry/junior/pull/2932)
- (task-execution) Fail the Turn record when the last attempt fails by @sentry-junior in [#2927](https://github.com/getsentry/junior/pull/2927)

### Internal Changes 🔧

- (automations) Remove the unused status input from scheduled edits by @sentry-junior in [#2909](https://github.com/getsentry/junior/pull/2909)
- (evals) Run behavioral and integration evals on Luna at high reasoning by @dcramer with @sentry-junior in [#2866](https://github.com/getsentry/junior/pull/2866)

## 0.286.0

Junior now shares conversation state, accepts stored-thread input, clarifies lifecycle ownership, prevents invalid child actions, improves recovery and context limits, and reduces feed refetches.

### Breaking Changes 🛠

- (conversations) Archive conversations for everyone by @dcramer with @sentry-junior in [#2900](https://github.com/getsentry/junior/pull/2900)

### New Features ✨

Stored Threads alone accept web input and retain root-only delivery; Tasks still return 409; search, GitHub, quotations, navigation, and sandbox refreshes improve.

#### Dashboard

- Treat camelCase capitals as word starts in the quick switcher by @BYK with @sentry-junior in [#2908](https://github.com/getsentry/junior/pull/2908)
- Move Code, System, and Memories into the profile menu by @BYK with @sentry-junior in [#2882](https://github.com/getsentry/junior/pull/2882)
- Match typos in the quick switcher with our own matcher by @BYK with @sentry-junior in [#2902](https://github.com/getsentry/junior/pull/2902)
- Show the GitHub mark on GitHub Events and Junior's GitHub replies by @BYK with @sentry-junior in [#2887](https://github.com/getsentry/junior/pull/2887)
- Show Threads in the sidebar and details panel by @dcramer with @sentry-junior in [#2851](https://github.com/getsentry/junior/pull/2851)
- Make Cmd+K a quick conversation switcher by @BYK with @sentry-junior in [#2878](https://github.com/getsentry/junior/pull/2878)
- Add Respond to the reply selection menu by @BYK with @sentry-junior in [#2879](https://github.com/getsentry/junior/pull/2879)

#### Tools

- Rank tool names by action and object, and say when no tool fits by @dcramer with @sentry-junior in [#2903](https://github.com/getsentry/junior/pull/2903)
- Improve tool search ranking with stemming, synonyms, and a ranking test by @dcramer with @sentry-junior in [#2898](https://github.com/getsentry/junior/pull/2898)
- Defer rarely used tools by @dcramer with @sentry-junior in [#2895](https://github.com/getsentry/junior/pull/2895)

#### Other

- (agents) End a Thread's sign-in-paused Turn on a tree stop by @dcramer with @sentry-junior in [#2845](https://github.com/getsentry/junior/pull/2845)
- (compaction) Split swap waits and log the input after a replacement by @thomasjiangcy with @sentry-junior in [#2911](https://github.com/getsentry/junior/pull/2911)
- (conversations) Accept a person's input in a Thread by @dcramer with @sentry-junior in [#2840](https://github.com/getsentry/junior/pull/2840)
- (github) Add commentOnIssue tool by @dcramer with @sentry-junior in [#2891](https://github.com/getsentry/junior/pull/2891)
- (sandbox) Move the sandbox runtime to Node 24 by @dcramer with @sentry-junior in [#2906](https://github.com/getsentry/junior/pull/2906)

### Bug Fixes 🐛

Compaction avoids duplicate work; runs recover, context stays bounded; child pinning returns 409, so pin root; tool, selection, worker handling improve.

#### Compaction

- Defer to a running background summary by @sentry-junior in [#2920](https://github.com/getsentry/junior/pull/2920)
- Swap a prepared summary only above the threshold by @thomasjiangcy with @sentry-junior in [#2912](https://github.com/getsentry/junior/pull/2912)
- Stop the compaction loop when kept context stays over the threshold by @thomasjiangcy with @sentry-junior in [#2914](https://github.com/getsentry/junior/pull/2914)

#### Other

- (agent-invocations) Resume child runs that lose their worker by @BYK with @sentry-junior in [#2886](https://github.com/getsentry/junior/pull/2886)
- (context) Send only new thread Messages as thread context by @thomasjiangcy with @sentry-junior in [#2917](https://github.com/getsentry/junior/pull/2917)
- (conversations) Refuse pinning a child Conversation by @dcramer with @sentry-junior in [#2862](https://github.com/getsentry/junior/pull/2862)
- (dashboard) Show the reply selection menu for touch selection by @BYK with @sentry-junior in [#2884](https://github.com/getsentry/junior/pull/2884)
- (mcp) Close clients of providers parked for authorization by @sentry-junior in [#2899](https://github.com/getsentry/junior/pull/2899)
- (task-execution) Stop a late worker from replying or saving after it lost the Lease by @dcramer with @sentry-junior in [#2901](https://github.com/getsentry/junior/pull/2901)
- (tools) Rank tool search on tool text and skip direct tools by @dcramer with @sentry-junior in [#2894](https://github.com/getsentry/junior/pull/2894)

### Documentation 📚

- (policies) Require one owner for each lifecycle state by @dcramer with @sentry-junior in [#2892](https://github.com/getsentry/junior/pull/2892)

### Internal Changes 🔧

More precise feed tokens reduce refetches; shared Slack lookups, bounded Thread context, propagated child metadata, and reduced sandbox tools simplify operation.

#### Dashboard

- Build feed and spend tokens from what they show by @BYK with @sentry-junior in [#2922](https://github.com/getsentry/junior/pull/2922)
- Split ConversationPage into dock and details parts by @dcramer with @sentry-junior in [#2833](https://github.com/getsentry/junior/pull/2833)

#### Other

- (api) Share Slack names for mentions across instances by @BYK with @sentry-junior in [#2921](https://github.com/getsentry/junior/pull/2921)
- (context) Trim thread Messages without summaries by @thomasjiangcy with @sentry-junior in [#2918](https://github.com/getsentry/junior/pull/2918)
- (conversations) Save a child's Location when it is created by @dcramer with @sentry-junior in [#2865](https://github.com/getsentry/junior/pull/2865)
- (sandbox) Remove grep, findFiles, and listDir tools by @dcramer with @sentry-junior in [#2896](https://github.com/getsentry/junior/pull/2896)
- (task-execution) Remove dead Conversation work state writers by @sentry-junior in [#2907](https://github.com/getsentry/junior/pull/2907)

## 0.285.0

Calls now handle large results safely, conversations support shared archiving and private read-position access, while onboarding and operational workflows become clearer and more efficient.

### New Features ✨

For calls using webFetch max_chars, remove it; all model calls truncate large results, while conversations gain tree archiving and dashboard controls.

#### Conversations

- Archive Threads for everyone and nest them in the feed by @dcramer with @sentry-junior in [#2841](https://github.com/getsentry/junior/pull/2841)
- Continue dashboard conversations in Slack by @BYK with @sentry-junior in [#2822](https://github.com/getsentry/junior/pull/2822)
- Add Conversation kind (root, thread, task) by @dcramer with @sentry-junior in [#2834](https://github.com/getsentry/junior/pull/2834)

#### Dashboard

- Mark links that open in a new tab with an outbound icon by @BYK with @sentry-junior in [#2872](https://github.com/getsentry/junior/pull/2872)
- Keep unread conversations in Needs attention until acted on by @BYK with @sentry-junior in [#2828](https://github.com/getsentry/junior/pull/2828)
- Send forms on Ctrl+Enter or Cmd+Enter by @BYK with @sentry-junior in [#2815](https://github.com/getsentry/junior/pull/2815)
- Put idle conversations with open pull requests in Needs attention by @BYK with @sentry-junior in [#2824](https://github.com/getsentry/junior/pull/2824)
- Fade long sidebar titles instead of an ellipsis by @betegon with @sentry-junior in [#2854](https://github.com/getsentry/junior/pull/2854)
- Group consecutive child agents into one transcript card by @dcramer with @sentry-junior in [#2855](https://github.com/getsentry/junior/pull/2855)
- Cmd+F transcript search, floating and closable with Escape by @betegon with @sentry-junior in [#2843](https://github.com/getsentry/junior/pull/2843)
- Rate a Reply once with the reader and a bad-reply comment by @betegon with @sentry-junior in [#2830](https://github.com/getsentry/junior/pull/2830)
- Polish the conversation context menu by @betegon with @sentry-junior in [#2844](https://github.com/getsentry/junior/pull/2844)
- Rename conversations from the sidebar menu by @betegon with @sentry-junior in [#2807](https://github.com/getsentry/junior/pull/2807)
- Mock composer and Quick question sends by @betegon with @sentry-junior in [#2829](https://github.com/getsentry/junior/pull/2829)

#### Other

- (prompt) Give each Turn input its own prompt part, with review item tags by @dcramer with @sentry-junior in [#2631](https://github.com/getsentry/junior/pull/2631)
- (tools) Cap model-facing tool results and save the full text by @thomasjiangcy with @sentry-junior in [#2823](https://github.com/getsentry/junior/pull/2823)

### Bug Fixes 🐛

Read-position privacy now matches conversation access; stopping and auto-archiving work correctly, while mobile composing, notifications, delivery, search, upgrades, and replies improve.

#### Api

- Require read access for conversation read reports by @sentry-junior in [#2876](https://github.com/getsentry/junior/pull/2876)
- Move the Conversation token with viewer state by @sentry-junior in [#2870](https://github.com/getsentry/junior/pull/2870)

#### Conversations

- Stop child agents when a person stops the parent by @dcramer with @sentry-junior in [#2832](https://github.com/getsentry/junior/pull/2832)
- Archive idle conversations and count child-agent work on the root by @BYK with @sentry-junior in [#2814](https://github.com/getsentry/junior/pull/2814)

#### Dashboard

- Let Android keyboards autocorrect when the composer setting is on by @BYK with @sentry-junior in [#2877](https://github.com/getsentry/junior/pull/2877)
- Settle stuck inline sends and report a late steer by @BYK with @sentry-junior in [#2428](https://github.com/getsentry/junior/pull/2428)
- Keep the mobile keyboard closed when returning home by @BYK with @sentry-junior in [#2873](https://github.com/getsentry/junior/pull/2873)
- Open the tapped notification after iOS resumes the app by @thomasjiangcy with @sentry-junior in [#2869](https://github.com/getsentry/junior/pull/2869)
- Keep the mobile reply composer at the bottom of short conversations by @thomasjiangcy with @sentry-junior in [#2867](https://github.com/getsentry/junior/pull/2867)
- Keep the mobile composer clear of the home indicator by @thomasjiangcy with @sentry-junior in [#2868](https://github.com/getsentry/junior/pull/2868)
- Send the provider photo when sharp cannot resize it by @BYK with @sentry-junior in [#2861](https://github.com/getsentry/junior/pull/2861)
- Fade the sidebar title under row actions by @betegon with @sentry-junior in [#2836](https://github.com/getsentry/junior/pull/2836)
- Give every enabled control a pointer cursor by @dcramer with @sentry-junior in [#2842](https://github.com/getsentry/junior/pull/2842)
- Scroll mobile conversation tags to the left screen edge by @betegon with @sentry-junior in [#2812](https://github.com/getsentry/junior/pull/2812)
- Stop Quick question panel horizontal scroll at narrow widths by @betegon with @sentry-junior in [#2808](https://github.com/getsentry/junior/pull/2808)

#### Other

- (agents) Carry event people up through child agent results as mentions by @BYK with @sentry-junior in [#2850](https://github.com/getsentry/junior/pull/2850)
- (briefs) Make linked issues findable by topic in Brief search by @BYK with @sentry-junior in [#2874](https://github.com/getsentry/junior/pull/2874)
- (cli) Derive the upgrade URL only from DATABASE_URL by @sentry-junior in [#2871](https://github.com/getsentry/junior/pull/2871)
- (docs) Restore code block styles on MDX pages by @dcramer with @sentry-junior in [#2857](https://github.com/getsentry/junior/pull/2857)
- (evals) Upgrade @sentry/roach to drop its @sentry/node 11.6.0 by @dcramer with @sentry-junior in [#2859](https://github.com/getsentry/junior/pull/2859)
- (events) Post Watch replies that must reach a person, fold silent Event Turns by @BYK with @sentry-junior in [#2875](https://github.com/getsentry/junior/pull/2875)

### Documentation 📚

- Separate onboarding steps users run from steps the build runs by @dcramer with @sentry-junior in [#2856](https://github.com/getsentry/junior/pull/2856)

### Internal Changes 🔧

Database, cache, polling, media, bundle, and lineage changes reduce repeated work while preserving behavior and preventing malformed traversal hangs.

#### Api

- Read detail state in one query and access once per request by @BYK with @sentry-junior in [#2820](https://github.com/getsentry/junior/pull/2820)
- Batch cost cache reads and share Slack team domains by @BYK with @sentry-junior in [#2821](https://github.com/getsentry/junior/pull/2821)

#### Dashboard

- Check versions every 10s while the reader is away by @BYK with @sentry-junior in [#2864](https://github.com/getsentry/junior/pull/2864)
- Poll one versions check in place of idle polls by @BYK with @sentry-junior in [#2863](https://github.com/getsentry/junior/pull/2863)
- Resize profile photos to 96px WebP before caching by @BYK with @sentry-junior in [#2860](https://github.com/getsentry/junior/pull/2860)
- Split first-load vendor code into stable chunks by @BYK with @sentry-junior in [#2818](https://github.com/getsentry/junior/pull/2818)
- Remove live spinner from conversation header by @betegon with @sentry-junior in [#2846](https://github.com/getsentry/junior/pull/2846)

#### Other

- (agent-invocations) Split and simplify the agent invocation store by @dcramer with @sentry-junior in [#2837](https://github.com/getsentry/junior/pull/2837)
- (conversations) Read Conversation lineage with one query by @dcramer with @sentry-junior in [#2831](https://github.com/getsentry/junior/pull/2831)

## 0.284.0

Dashboard users can schedule Web Push notifications, work more smoothly on mobile, and rely on broader composing, navigation, appearance, and migration fixes.

### New Features ✨

#### Dashboard

- Add phone notifications with working hours by @sentry-junior in [#2357](https://github.com/getsentry/junior/pull/2357)
- Add mobile swipe gestures to image preview and composer by @sentry-junior in [#2813](https://github.com/getsentry/junior/pull/2813)

### Bug Fixes 🐛

Dashboard fixes improve composing, navigation, mobile palettes, iOS app appearance, and migration targeting across Neon and local Postgres.

#### Dashboard

- Focus the home composer on open by @betegon with @sentry-junior in [#2806](https://github.com/getsentry/junior/pull/2806)
- Add a line on Return in the composer on touch screens by @sentry-junior in [#2816](https://github.com/getsentry/junior/pull/2816)
- Return mobile back from the event log to its conversation by @sentry-junior in [#2819](https://github.com/getsentry/junior/pull/2819)
- Stop the iOS top blur in the Home Screen app by @sentry-junior in [#2811](https://github.com/getsentry/junior/pull/2811)
- Show every command palette row on mobile by @sentry-junior in [#2809](https://github.com/getsentry/junior/pull/2809)

#### Other

- (upgrade) Run migrations on the direct Neon endpoint by @sentry-junior in [#2810](https://github.com/getsentry/junior/pull/2810)

## 0.283.0

Junior expands everyday workflows, strengthens dashboard and mobile dependability, clarifies conversations, improves composing, and keeps documentation and package releases aligned for smoother use.

### New Features ✨

Dashboard navigation, media handling, conversation actions, homepage setup, Restream integration, and sandbox previews expand Junior’s capabilities.

#### Dashboard

- Replace the sidebar search and title with a New conversation row by @thomasjiangcy with @sentry-junior in [#2801](https://github.com/getsentry/junior/pull/2801)
- Add a command palette for search and navigation by @thomasjiangcy with @sentry-junior in [#2799](https://github.com/getsentry/junior/pull/2799)
- Show transcript attachments in equal tiles by @sentry-junior in [#2804](https://github.com/getsentry/junior/pull/2804)
- Play video attachments in the transcript by @thomasjiangcy with @sentry-junior in [#2795](https://github.com/getsentry/junior/pull/2795)
- Mark sidebar conversations unread from a context menu by @sentry-junior in [#2773](https://github.com/getsentry/junior/pull/2773)
- Make the conversation details panel resizable by @betegon with @sentry-junior in [#2780](https://github.com/getsentry/junior/pull/2780)
- Put mobile conversation tags under the title by @betegon with @sentry-junior in [#2777](https://github.com/getsentry/junior/pull/2777)
- Drag to reorder pinned conversations by @thomasjiangcy with @sentry-junior in [#2786](https://github.com/getsentry/junior/pull/2786)
- Show the conversation list on the home page by @thomasjiangcy with @sentry-junior in [#2782](https://github.com/getsentry/junior/pull/2782)
- Page through and zoom images in the image preview by @thomasjiangcy with @sentry-junior in [#2784](https://github.com/getsentry/junior/pull/2784)
- Show conversation archive and action errors as toasts by @sentry-junior in [#2781](https://github.com/getsentry/junior/pull/2781)

#### Other

- (api) Serve conversation attachment byte ranges by @thomasjiangcy with @sentry-junior in [#2794](https://github.com/getsentry/junior/pull/2794)
- (docs) Lead the homepage with Junior holding a notepad by @dcramer with @sentry-junior in [#2791](https://github.com/getsentry/junior/pull/2791)
- (restream) Add Restream MCP plugin package by @dcramer with @sentry-junior in [#2752](https://github.com/getsentry/junior/pull/2752)
- (sandbox) Add createPreview tool for sandbox servers by @sentry-junior in [#2775](https://github.com/getsentry/junior/pull/2775)

### Bug Fixes 🐛

Dashboard drafts and mobile layouts work more reliably, while documentation presentation and package release alignment are corrected.

#### Dashboard

- Widen the sidebar glyph column to align section headings by @thomasjiangcy with @sentry-junior in [#2798](https://github.com/getsentry/junior/pull/2798)
- Open new conversations with the first message in place by @sentry-junior in [#2766](https://github.com/getsentry/junior/pull/2766)
- Keep pinned conversations in place on new activity by @thomasjiangcy with @sentry-junior in [#2788](https://github.com/getsentry/junior/pull/2788)
- Keep the mobile composer above the iOS keyboard by @MathurAditya724 with @sentry-junior in [#2658](https://github.com/getsentry/junior/pull/2658)
- Open file attachments in a new window by @thomasjiangcy with @sentry-junior in [#2785](https://github.com/getsentry/junior/pull/2785)

#### Other

- (docs) Fill the homepage with the hero and drop the top bar by @dcramer with @sentry-junior in [#2793](https://github.com/getsentry/junior/pull/2793)
- (restream) Align package version with the 0.282.0 release by @sentry-junior in [#2802](https://github.com/getsentry/junior/pull/2802)

### Internal Changes 🔧

- (dashboard) Fold long Quick question quotes and tighten the composer by @sentry-junior in [#2753](https://github.com/getsentry/junior/pull/2753)

## 0.282.0

Users can navigate conversations, assign issues, trust approval status, and receive firewall alerts, while releases and data operations become safer and more predictable.

### New Features ✨

Users gain clearer conversation navigation, issue assignment, and firewall challenge alerting.

#### Dashboard

- Add copy and thumbs up/down actions to Junior replies by @betegon with @sentry-junior in [#2763](https://github.com/getsentry/junior/pull/2763)
- Add a message outline beside the conversation transcript by @betegon with @sentry-junior in [#2756](https://github.com/getsentry/junior/pull/2756)
- Show the unread Message count on Catch me up by @BYK with @sentry-junior in [#2762](https://github.com/getsentry/junior/pull/2762)

#### Other

- (github) Claim an issue for the requester when work starts by @sentry-junior in [#2771](https://github.com/getsentry/junior/pull/2771)
- (sandbox) Log Vercel firewall challenges on sandbox egress by @sentry-junior in [#2778](https://github.com/getsentry/junior/pull/2778)

### Bug Fixes 🐛

- (github) Check merge state and auto-merge before approval replies by @BYK with @sentry-junior in [#2767](https://github.com/getsentry/junior/pull/2767)
- (upgrade) Build marked index migrations concurrently by @sentry-junior in [#2772](https://github.com/getsentry/junior/pull/2772)

### Internal Changes 🔧

The system improves data access, dashboard delivery, release controls, connection reuse, and cleanup of retired metadata.

#### Api

- Read list previews and costs without scanning every event by @BYK with @sentry-junior in [#2761](https://github.com/getsentry/junior/pull/2761)
- Read access, root, and viewer once per detail request by @sentry-junior in [#2758](https://github.com/getsentry/junior/pull/2758)

#### Dashboard

- Build client scripts with rolldown to merge tiny chunks by @sentry-junior in [#2765](https://github.com/getsentry/junior/pull/2765)
- Start the first conversation read from the page head by @BYK with @sentry-junior in [#2764](https://github.com/getsentry/junior/pull/2764)
- Serve styles, fonts, and avatar as hashed static assets by @BYK with @sentry-junior in [#2757](https://github.com/getsentry/junior/pull/2757)
- Refine conversation typography and spacing by @betegon in [#2736](https://github.com/getsentry/junior/pull/2736)
- Use body weight and muted icons in menu rows by @thomasjiangcy with @sentry-junior in [#2751](https://github.com/getsentry/junior/pull/2751)

#### Release

- Use Craft's default changelog categories by @BYK with @sentry-junior in [#2759](https://github.com/getsentry/junior/pull/2759)
- Prepare releases with the Craft action and AI summaries by @BYK with @sentry-junior in [#2745](https://github.com/getsentry/junior/pull/2745)

#### Other

- (db) Keep idle Neon pool clients for 60s by @sentry-junior in [#2760](https://github.com/getsentry/junior/pull/2760)
- Remove leftovers of the retired router, handoff, and private memory by @sentry-junior in [#2754](https://github.com/getsentry/junior/pull/2754)

## 0.281.0

### New Features ✨

#### Dashboard

- Adapt queued messages to the available space by @betegon in [#2678](https://github.com/getsentry/junior/pull/2678)
- Show the event log as a title bar breadcrumb by @thomasjiangcy with @sentry-junior in [#2729](https://github.com/getsentry/junior/pull/2729)
- Compact the Brief and conversation details by @betegon in [#2677](https://github.com/getsentry/junior/pull/2677)

#### Other

- (compaction) Request a background summary after each model call by @thomasjiangcy with @sentry-junior in [#2743](https://github.com/getsentry/junior/pull/2743)

### Bug Fixes 🐛

- (github) Keep requester attribution when Junior updates a body by @lcian with @sentry-junior in [#2742](https://github.com/getsentry/junior/pull/2742)

### Internal Changes 🔧

#### Api

- Return only newer events to detail polls by @thomasjiangcy with @sentry-junior in [#2749](https://github.com/getsentry/junior/pull/2749)
- Trace request-thread work and sign-in redirects by @thomasjiangcy with @sentry-junior in [#2746](https://github.com/getsentry/junior/pull/2746)

#### Dashboard

- Mount only visible transcript rows by @BYK with @sentry-junior in [#2741](https://github.com/getsentry/junior/pull/2741)
- Read the mailbox and detail in one poll request by @thomasjiangcy with @sentry-junior in [#2748](https://github.com/getsentry/junior/pull/2748)
- Show linked work status in an icon tooltip by @thomasjiangcy with @sentry-junior in [#2747](https://github.com/getsentry/junior/pull/2747)
- Time the API response body read in browser spans by @thomasjiangcy with @sentry-junior in [#2735](https://github.com/getsentry/junior/pull/2735)
- Bundle only browser tracing from the Sentry SDK by @sentry-junior in [#2740](https://github.com/getsentry/junior/pull/2740)

#### Other

- (briefs) Remove open decisions from the Brief by @thomasjiangcy with @sentry-junior in [#2744](https://github.com/getsentry/junior/pull/2744)

## 0.280.0

### New Features ✨

#### Dashboard

- Add Other… to button review item questions by @sentry-junior in [#2737](https://github.com/getsentry/junior/pull/2737)
- Open linked rows from the page around them by @BYK with @sentry-junior in [#2727](https://github.com/getsentry/junior/pull/2727)
- Catch readers up on unread Conversation activity by @BYK with @sentry-junior in [#2657](https://github.com/getsentry/junior/pull/2657)

### Bug Fixes 🐛

#### Dashboard

- Open the transcript again when a link at open fails by @BYK with @sentry-junior in [#2732](https://github.com/getsentry/junior/pull/2732)
- Count the reader's own Messages as read by @BYK with @sentry-junior in [#2730](https://github.com/getsentry/junior/pull/2730)
- Return home at once when archiving from a conversation by @BYK with @sentry-junior in [#2728](https://github.com/getsentry/junior/pull/2728)

#### Other

- (github) Reply to the thread root when in_reply_to names a reply by @sentry-junior in [#2693](https://github.com/getsentry/junior/pull/2693)

### Internal Changes 🔧

#### Api

- Hold 150 events in default dashboard pages by @BYK with @sentry-junior in [#2739](https://github.com/getsentry/junior/pull/2739)
- Open conversation detail at the last 3 Turns in one pass by @thomasjiangcy with @sentry-junior in [#2722](https://github.com/getsentry/junior/pull/2722)

#### Dashboard

- Simplify the conversation header and menus by @betegon in [#2676](https://github.com/getsentry/junior/pull/2676)
- Preload first-load chunks and load the drawer on demand by @sentry-junior in [#2738](https://github.com/getsentry/junior/pull/2738)
- Load pages outside the conversation workspace on demand by @sentry-junior in [#2734](https://github.com/getsentry/junior/pull/2734)
- Keep the detail version when the reader marks a Conversation read by @thomasjiangcy with @sentry-junior in [#2720](https://github.com/getsentry/junior/pull/2720)
- Mount only visible event log rows by @BYK with @sentry-junior in [#2733](https://github.com/getsentry/junior/pull/2733)
- Drop zod locales and Drizzle from the browser bundle by @sentry-junior in [#2731](https://github.com/getsentry/junior/pull/2731)

#### Other

- (github) Share one GitHub API helper across tools by @BYK with @sentry-junior in [#2692](https://github.com/getsentry/junior/pull/2692)

## 0.279.0

### New Features ✨

#### Mcp

- Let sendMessage join the running Turn by @dcramer with @sentry-junior in [#2709](https://github.com/getsentry/junior/pull/2709)
- Follow a Conversation with a cursor by @dcramer with @sentry-junior in [#2707](https://github.com/getsentry/junior/pull/2707)
- Return pending messages and describe MCP tool results by @dcramer with @sentry-junior in [#2706](https://github.com/getsentry/junior/pull/2706)
- Add a conversations:write scope to start and continue Conversations by @dcramer with @sentry-junior in [#2704](https://github.com/getsentry/junior/pull/2704)
- Expose the remaining conversation controls by @dcramer with @sentry-junior in [#2702](https://github.com/getsentry/junior/pull/2702)

#### Other

- (plugins) Record plugin model cost in every Conversation context by @dcramer with @sentry-junior in [#2701](https://github.com/getsentry/junior/pull/2701)
- (slack) Add channel topic and description to session context by @sentry-junior in [#2696](https://github.com/getsentry/junior/pull/2696)
- (telemetry) Name dashboard and server spans after route patterns by @sentry-junior in [#2717](https://github.com/getsentry/junior/pull/2717)
- (xdotcom) Add read-only X plugin by @dcramer with @sentry-junior in [#2698](https://github.com/getsentry/junior/pull/2698)

### Bug Fixes 🐛

- (codemode) Give scripts the result of MCP tool calls by @lcian with @sentry-junior in [#2669](https://github.com/getsentry/junior/pull/2669)
- (dashboard) Show a Watch on linked work in its linked work row by @thomasjiangcy with @sentry-junior in [#2726](https://github.com/getsentry/junior/pull/2726)
- (github) Keep co-authors when Junior rewrites commits by @thomasjiangcy with @sentry-junior in [#2699](https://github.com/getsentry/junior/pull/2699)
- (release) Align xdotcom version with the 0.278.0 release by @thomasjiangcy with @sentry-junior in [#2711](https://github.com/getsentry/junior/pull/2711)
- (sentry) Hide sandbox egress tokens and request bodies from telemetry by @thomasjiangcy with @sentry-junior in [#2715](https://github.com/getsentry/junior/pull/2715)
- (slack) Link Review item card titles to the subject by @dcramer with @sentry-junior in [#2710](https://github.com/getsentry/junior/pull/2710)

### Internal Changes 🔧

#### Dashboard

- Serve dashboard browser files as static assets by @thomasjiangcy with @sentry-junior in [#2725](https://github.com/getsentry/junior/pull/2725)
- Embed core data in the dashboard page by @thomasjiangcy with @sentry-junior in [#2724](https://github.com/getsentry/junior/pull/2724)
- Prefetch a Conversation when its list row is hovered by @thomasjiangcy with @sentry-junior in [#2723](https://github.com/getsentry/junior/pull/2723)
- Read the mailbox with the first conversation detail by @thomasjiangcy with @sentry-junior in [#2716](https://github.com/getsentry/junior/pull/2716)
- Read Conversation list authors from an index by @thomasjiangcy with @sentry-junior in [#2714](https://github.com/getsentry/junior/pull/2714)

#### Db

- Raise the Neon pool to 10 connections by @thomasjiangcy with @sentry-junior in [#2712](https://github.com/getsentry/junior/pull/2712)
- Index plugin event reads for one Conversation by @thomasjiangcy with @sentry-junior in [#2713](https://github.com/getsentry/junior/pull/2713)
- Drop unused agent invocation model_profile column by @sentry-junior in [#2700](https://github.com/getsentry/junior/pull/2700)

#### Other

- (briefs) Generate Briefs with the fast model by @thomasjiangcy with @sentry-junior in [#2719](https://github.com/getsentry/junior/pull/2719)
- (evals) Use the @sentry/roach package for eval recordings by @dcramer with @sentry-junior in [#2703](https://github.com/getsentry/junior/pull/2703)

## 0.278.0

### New Features ✨

#### Dashboard

- Let readers resize the conversation sidebar by @betegon with @sentry-junior in [#2686](https://github.com/getsentry/junior/pull/2686)
- Open long transcripts at the read position by @BYK with @sentry-junior in [#2635](https://github.com/getsentry/junior/pull/2635)
- Let readers collapse the conversation sidebar by @betegon in [#2675](https://github.com/getsentry/junior/pull/2675)

#### Other

- (access) Isolate private Conversations by @sentry-junior in [#2691](https://github.com/getsentry/junior/pull/2691)
- (agents) Replace listAgents with searchAgents and one conversation access rule by @dcramer with @sentry-junior in [#2672](https://github.com/getsentry/junior/pull/2672)
- (events) Keep routine Watch replies out of Slack by @BYK with @sentry-junior in [#2659](https://github.com/getsentry/junior/pull/2659)
- (github) Add a tool to comment on pull requests by @BYK with @sentry-junior in [#2690](https://github.com/getsentry/junior/pull/2690)

### Bug Fixes 🐛

#### Dashboard

- Shorten auto archive toggle and move help to a popover by @BYK with @sentry-junior in [#2685](https://github.com/getsentry/junior/pull/2685)
- Send the detail version in a custom header by @BYK with @sentry-junior in [#2687](https://github.com/getsentry/junior/pull/2687)

#### Google

- Rank meeting slots by meeting days and focus time, with flexible lunch and breaks by @BYK with @sentry-junior in [#2666](https://github.com/getsentry/junior/pull/2666)
- Open calendar event links in the viewer's Workspace account by @BYK with @sentry-junior in [#2682](https://github.com/getsentry/junior/pull/2682)

#### Other

- (memory) Make all memory public by @dcramer with @sentry-junior in [#2684](https://github.com/getsentry/junior/pull/2684)
- (task) Answer Event questions where they were asked by @BYK with @sentry-junior in [#2689](https://github.com/getsentry/junior/pull/2689)

### Internal Changes 🔧

- (agent) Remove model handoff, Turn router, and model profiles by @dcramer with @sentry-junior in [#2681](https://github.com/getsentry/junior/pull/2681)
- (dashboard) Cache model usage sums with a seq watermark by @BYK with @sentry-junior in [#2688](https://github.com/getsentry/junior/pull/2688)

## 0.277.0

### New Features ✨

#### Dashboard

- Pin conversations in the sidebar by @thomasjiangcy with @sentry-junior in [#2663](https://github.com/getsentry/junior/pull/2663)
- Add a copy button and highlight untagged code blocks by @MathurAditya724 with @sentry-junior in [#2664](https://github.com/getsentry/junior/pull/2664)

#### Other

- (conversations) Auto-archive conversations when their work is done by @sentry-junior in [#2541](https://github.com/getsentry/junior/pull/2541)
- (github) Check GitHub status for unexplained GitHub and CI failures by @BYK with @sentry-junior in [#2662](https://github.com/getsentry/junior/pull/2662)
- (mcp) Record audit events for chosen MCP tools by @dcramer with @sentry-junior in [#2671](https://github.com/getsentry/junior/pull/2671)
- (notion) Let the service account create and update pages by @dcramer with @sentry-junior in [#2670](https://github.com/getsentry/junior/pull/2670)
- (plugins) Add an afterToolExecute hook for checks on finished tool calls by @sentry-junior in [#2646](https://github.com/getsentry/junior/pull/2646)

### Bug Fixes 🐛

#### Dashboard

- Keep the return page when Google sign-in fails by @dcramer with @sentry-junior in [#2674](https://github.com/getsentry/junior/pull/2674)
- Refresh the details panel when conversation detail changes by @thomasjiangcy with @sentry-junior in [#2667](https://github.com/getsentry/junior/pull/2667)
- Separate memories in popovers and the memory list by @thomasjiangcy with @sentry-junior in [#2660](https://github.com/getsentry/junior/pull/2660)

#### Other

- (slack) Convert canvas HTML to Markdown on read by @sentry-junior in [#2647](https://github.com/getsentry/junior/pull/2647)

### Internal Changes 🔧

#### Dashboard

- Skip rebuilding unchanged conversation detail on polls by @BYK with @sentry-junior in [#2655](https://github.com/getsentry/junior/pull/2655)
- Use shadcn primitives for hand-rolled notices and toggles by @MathurAditya724 with @sentry-junior in [#2661](https://github.com/getsentry/junior/pull/2661)

## 0.276.0

### New Features ✨

#### Dashboard

- Open watched GitHub resources from conversation details by @sentry-junior in [#2653](https://github.com/getsentry/junior/pull/2653)
- Show a spinner for running conversations in card lists by @BYK with @sentry-junior in [#2614](https://github.com/getsentry/junior/pull/2614)
- Send browser performance spans to Sentry by @thomasjiangcy with @sentry-junior in [#2652](https://github.com/getsentry/junior/pull/2652)
- Add Quick question side panel as a hidden read-only fork by @sentry-junior in [#2649](https://github.com/getsentry/junior/pull/2649)
- Show conversation memories in popovers by @thomasjiangcy with @sentry-junior in [#2641](https://github.com/getsentry/junior/pull/2641)

#### Other

- (github) Link stacked pull requests into a GitHub stack by @BYK with @sentry-junior in [#2633](https://github.com/getsentry/junior/pull/2633)
- (mcp) Redesign the MCP and ACP sign-in pages by @dcramer with @sentry-junior in [#2639](https://github.com/getsentry/junior/pull/2639)
- (review-items) Record each review item change on its message by @sentry-junior in [#2625](https://github.com/getsentry/junior/pull/2625)

### Bug Fixes 🐛

#### Dashboard

- Show conversation cost in the title bar by @thomasjiangcy with @sentry-junior in [#2645](https://github.com/getsentry/junior/pull/2645)
- Show inbox messages near the ask by @dcramer with @sentry-junior in [#2622](https://github.com/getsentry/junior/pull/2622)
- Stop transcript jumps while scrolling up on mobile by @BYK with @sentry-junior in [#2634](https://github.com/getsentry/junior/pull/2634)

#### Events

- Render each linked Event person once by @BYK with @sentry-junior in [#2624](https://github.com/getsentry/junior/pull/2624)
- Tell the agent to write "you" to an Event doer outside People involved by @BYK with @sentry-junior in [#2623](https://github.com/getsentry/junior/pull/2623)

#### Other

- (agent-invocations) Tell the parent when a child's work stops after its tries run out by @dcramer with @sentry-junior in [#2627](https://github.com/getsentry/junior/pull/2627)
- (ci) Update Frameshift actions to v0.2.1 by @dcramer and @claude in [#2637](https://github.com/getsentry/junior/pull/2637)
- (compaction) Ignore stale usage in replacement estimates by @thomasjiangcy with @sentry-junior in [#2648](https://github.com/getsentry/junior/pull/2648)
- (github) Check for a stack before merging the base on conflicts by @sentry-junior in [#2598](https://github.com/getsentry/junior/pull/2598)
- (mcp) Let browsers send Origin on the consent POST by @dcramer with @sentry-junior in [#2638](https://github.com/getsentry/junior/pull/2638)
- (slack) Read channel IDs from public search permalinks by @lcian with @sentry-junior in [#2593](https://github.com/getsentry/junior/pull/2593)
- (tests) Use webActorFromUser in web batch test by @dcramer with @sentry-junior in [#2643](https://github.com/getsentry/junior/pull/2643)

### Documentation 📚

- (policies) Add prompt marker policy by @dcramer with @sentry-junior in [#2628](https://github.com/getsentry/junior/pull/2628)

### Internal Changes 🔧

#### Dashboard

- Read assistant usage fields once per event row by @sentry-junior in [#2650](https://github.com/getsentry/junior/pull/2650)
- Show only a lock icon for private conversations in the title bar by @thomasjiangcy with @sentry-junior in [#2644](https://github.com/getsentry/junior/pull/2644)

#### Other

- (tools) Use snake_case keys in tool inputs and results by @dcramer with @sentry-junior in [#2629](https://github.com/getsentry/junior/pull/2629)
- (web) Use the User id for web Actors by @dcramer with @sentry-junior in [#2630](https://github.com/getsentry/junior/pull/2630)

## 0.275.0

### New Features ✨

#### Compaction

- Prepare a summary in a background job by @sentry-junior in [#2606](https://github.com/getsentry/junior/pull/2606)
- Swap in prepared background summaries by @sentry-junior in [#2605](https://github.com/getsentry/junior/pull/2605)
- Summarize with the agent model and cached request prefix by @sentry-junior in [#2602](https://github.com/getsentry/junior/pull/2602)

#### Dashboard

- Use the top bar on tall desktop windows by @thomasjiangcy with @sentry-junior in [#2616](https://github.com/getsentry/junior/pull/2616)
- Restore the Needs attention conversation section by @BYK with @sentry-junior in [#2610](https://github.com/getsentry/junior/pull/2610)
- Show a spinner for running conversations in the sidebar by @thomasjiangcy with @sentry-junior in [#2608](https://github.com/getsentry/junior/pull/2608)
- Rework the conversation page around a context panel by @sentry-junior in [#2603](https://github.com/getsentry/junior/pull/2603)

#### Other

- (slack) Send current-message images natively to image models by @thomasjiangcy with @sentry-junior in [#2617](https://github.com/getsentry/junior/pull/2617)

### Bug Fixes 🐛

#### Dashboard

- Center the jump to latest pill above the composer by @thomasjiangcy with @sentry-junior in [#2612](https://github.com/getsentry/junior/pull/2612)
- Anchor the Inbox count badge to the icon by @thomasjiangcy with @sentry-junior in [#2609](https://github.com/getsentry/junior/pull/2609)
- Keep Escape, location, and review chips working in the context panel by @sentry-junior in [#2604](https://github.com/getsentry/junior/pull/2604)

#### Web Fetch

- Cancel the body when a read times out by @thomasjiangcy with @sentry-junior in [#2620](https://github.com/getsentry/junior/pull/2620)
- Ask for Markdown and keep pages over the byte limit by @thomasjiangcy with @sentry-junior in [#2618](https://github.com/getsentry/junior/pull/2618)

#### Other

- (codemode) Prefer one script for multi-call work and say how calls order by @thomasjiangcy with @sentry-junior in [#2615](https://github.com/getsentry/junior/pull/2615)
- (compaction) Keep the background mark and result on the current history by @sentry-junior in [#2611](https://github.com/getsentry/junior/pull/2611)
- (sandbox) Allow file tools to use /tmp by @thomasjiangcy with @sentry-junior in [#2619](https://github.com/getsentry/junior/pull/2619)

### Internal Changes 🔧

- (workspaces) List Workspaces in the turn context by @thomasjiangcy with @sentry-junior in [#2613](https://github.com/getsentry/junior/pull/2613)

## 0.274.0

### New Features ✨

#### Conversations

- Add readConversationEvent tool by @sentry-junior in [#2601](https://github.com/getsentry/junior/pull/2601)
- Read background compaction events and check history version on replace by @sentry-junior in [#2600](https://github.com/getsentry/junior/pull/2600)

#### Dashboard

- Add per-browser autocorrect setting for the composer by @BYK with @sentry-junior in [#2575](https://github.com/getsentry/junior/pull/2575)
- Group conversation sidebar by time with review chips by @sentry-junior in [#2594](https://github.com/getsentry/junior/pull/2594)

#### Other

- (github) Restack stacked pull requests after a merge by @BYK with @sentry-junior in [#2597](https://github.com/getsentry/junior/pull/2597)

### Internal Changes 🔧

- (memory) Use the HNSW index for public memory recall by @sentry-junior in [#2596](https://github.com/getsentry/junior/pull/2596)
- (telemetry) Give each context compaction its own span by @sentry-junior in [#2599](https://github.com/getsentry/junior/pull/2599)

## 0.273.0

### New Features ✨

- (dashboard) Move desktop primary navigation into an icon rail by @thomasjiangcy with @sentry-junior in [#2583](https://github.com/getsentry/junior/pull/2583)
- (mcp) Add scoped read tools for conversations, review items, and automations by @dcramer with @sentry-junior in [#2573](https://github.com/getsentry/junior/pull/2573)
- (memory) Rank automatic recall with a reranker by @thomasjiangcy with @sentry-junior in [#2585](https://github.com/getsentry/junior/pull/2585)
- (telemetry) Record AI Gateway request phases on chat spans by @sentry-junior in [#2589](https://github.com/getsentry/junior/pull/2589)

### Bug Fixes 🐛

#### Dashboard

- Hide agent history a fork child inherited from its parent by @sentry-junior in [#2582](https://github.com/getsentry/junior/pull/2582)
- Hide items assigned only to others from the inbox by @sentry-junior in [#2581](https://github.com/getsentry/junior/pull/2581)
- Show author photos and names on transcript messages by @BYK with @sentry-junior in [#2557](https://github.com/getsentry/junior/pull/2557)

#### Other

- (codemode) Say how scripts reach catalog and MCP tools by @thomasjiangcy with @sentry-junior in [#2578](https://github.com/getsentry/junior/pull/2578)
- (gateway) Send the conversation ID as the AI Gateway session ID by @thomasjiangcy with @sentry-junior in [#2590](https://github.com/getsentry/junior/pull/2590)
- (github) Act on feedback in pull request approvals by @dcramer with @sentry-junior in [#2577](https://github.com/getsentry/junior/pull/2577)
- (guardian) Count one model tool call as one rejection attempt by @dcramer with @sentry-junior in [#2553](https://github.com/getsentry/junior/pull/2553)
- (slack) Keep each Turn to a single Actor by @dcramer with @sentry-junior in [#2574](https://github.com/getsentry/junior/pull/2574)

### Internal Changes 🔧

#### Memory

- Start lexical search while the query embeds by @thomasjiangcy with @sentry-junior in [#2579](https://github.com/getsentry/junior/pull/2579)
- Archive expired memories in the heartbeat by @thomasjiangcy with @sentry-junior in [#2580](https://github.com/getsentry/junior/pull/2580)

#### Sandbox

- Skip the reuse probe right after resume or create by @thomasjiangcy with @sentry-junior in [#2587](https://github.com/getsentry/junior/pull/2587)
- Prepare a resumed sandbox while its network policy applies by @thomasjiangcy with @sentry-junior in [#2591](https://github.com/getsentry/junior/pull/2591)
- Read repository instructions with one command by @thomasjiangcy with @sentry-junior in [#2592](https://github.com/getsentry/junior/pull/2592)

#### Other

- (dashboard) Build the nav rail on the shadcn Sidebar by @thomasjiangcy with @sentry-junior in [#2586](https://github.com/getsentry/junior/pull/2586)
- (github) Prepare sandbox Git in one command by @thomasjiangcy with @sentry-junior in [#2588](https://github.com/getsentry/junior/pull/2588)

## 0.272.0

### New Features ✨

#### Dashboard

- Keep each reader's place in a Conversation by @BYK with @sentry-junior in [#2513](https://github.com/getsentry/junior/pull/2513)
- Show archived inbox items only in search by @dcramer with @sentry-junior in [#2564](https://github.com/getsentry/junior/pull/2564)

#### Other

- (agents) Let top-level agents message each other by @dcramer with @sentry-junior in [#2566](https://github.com/getsentry/junior/pull/2566)
- (automations) Select event automation resources with match filters by @dcramer with @sentry-junior in [#2572](https://github.com/getsentry/junior/pull/2572)
- (images) Generate images with GPT Image through the AI SDK by @gricha with @sentry-junior in [#2317](https://github.com/getsentry/junior/pull/2317)

### Bug Fixes 🐛

- (agent-invocations) Keep one active agent invocation per child by @dcramer with @sentry-junior in [#2558](https://github.com/getsentry/junior/pull/2558)
- (automations) Let anyone manage public automations and move them to a named channel by @dcramer and @geoffg-sentry with @sentry-junior in [#2561](https://github.com/getsentry/junior/pull/2561)
- (conversations) Add participants only when they start a Turn by @dcramer with @sentry-junior in [#2571](https://github.com/getsentry/junior/pull/2571)
- (review-items) Let a person only dismiss a notice by @dcramer with @sentry-junior in [#2563](https://github.com/getsentry/junior/pull/2563)
- (task-execution) Supersede stale mailbox Turns on new input by @BYK with @sentry-junior in [#2562](https://github.com/getsentry/junior/pull/2562)

### Documentation 📚

- (agents) Remove directory AGENTS.md files by @dcramer with @sentry-junior in [#2569](https://github.com/getsentry/junior/pull/2569)

## 0.271.0

### New Features ✨

#### Dashboard

- Move API tokens and identities under Settings by @dcramer with @sentry-junior in [#2551](https://github.com/getsentry/junior/pull/2551)
- Show the inbox as one decision at a time by @dcramer with @sentry-junior in [#2550](https://github.com/getsentry/junior/pull/2550)

#### Other

- (review-desk) Link Review items to the Turn that added them by @dcramer with @sentry-junior in [#2548](https://github.com/getsentry/junior/pull/2548)
- (review-items) Mark the recommended option of a question by @dcramer with @sentry-junior in [#2549](https://github.com/getsentry/junior/pull/2549)
- (slack) Optionally auto-join new public channels by @dcramer with @sentry-junior in [#2560](https://github.com/getsentry/junior/pull/2560)

### Bug Fixes 🐛

- (artifacts) Publish images without Guardian review by @dcramer with @sentry-junior in [#2552](https://github.com/getsentry/junior/pull/2552)
- (review-items) Assign plugin notices only to people in their Conversation by @dcramer with @sentry-junior in [#2546](https://github.com/getsentry/junior/pull/2546)
- (slack) Drop the [Continued below] marker and split replies at 4,000 chars by @dcramer with @sentry-junior in [#2555](https://github.com/getsentry/junior/pull/2555)

### Documentation 📚

- (agents) Compress the root AGENTS.md and add "Don't state the obvious" by @dcramer with @sentry-junior in [#2547](https://github.com/getsentry/junior/pull/2547)

## 0.270.0

### New Features ✨

#### Codemode

- Register the codemode tool by @thomasjiangcy with @sentry-junior in [#2544](https://github.com/getsentry/junior/pull/2544)
- Add tool execution bridge by @thomasjiangcy with @sentry-junior in [#2539](https://github.com/getsentry/junior/pull/2539)
- Define Code Mode telemetry names by @thomasjiangcy with @sentry-junior in [#2528](https://github.com/getsentry/junior/pull/2528)
- Ship QuickJS files in Nitro Function output by @thomasjiangcy with @sentry-junior in [#2531](https://github.com/getsentry/junior/pull/2531)

#### Other

- (dashboard) Add Needs your attention section and collapsible sections by @BYK with @sentry-junior in [#2540](https://github.com/getsentry/junior/pull/2540)
- (github) Check for merge conflicts on pull request webhook events by @BYK with @sentry-junior in [#2501](https://github.com/getsentry/junior/pull/2501)
- (guardian) Review tool actions as a batch by @thomasjiangcy with @sentry-junior in [#2530](https://github.com/getsentry/junior/pull/2530)
- (memory) Store one vector per embedding model and backfill in the heartbeat by @thomasjiangcy with @sentry-junior in [#2542](https://github.com/getsentry/junior/pull/2542)
- (tools) Add codemode exposure and give modelOnly its meaning by @thomasjiangcy with @sentry-junior in [#2529](https://github.com/getsentry/junior/pull/2529)

### Bug Fixes 🐛

#### Agent

- Run removed profile bindings on the default profile by @thomasjiangcy with @sentry-junior in [#2538](https://github.com/getsentry/junior/pull/2538)
- Skip context compaction after the final reply by @sentry-junior in [#2527](https://github.com/getsentry/junior/pull/2527)

#### Dashboard

- Lead the reader to a new review item question by @sentry-junior in [#2533](https://github.com/getsentry/junior/pull/2533)
- Render all display text through one DisplayText component by @BYK with @sentry-junior in [#2537](https://github.com/getsentry/junior/pull/2537)
- Ask before a reply drops unsent review item answers by @BYK with @sentry-junior in [#2536](https://github.com/getsentry/junior/pull/2536)
- Send a JSON body when signing out by @BYK with @sentry-junior in [#2534](https://github.com/getsentry/junior/pull/2534)
- Hold the reader's place when transcript layout changes by @BYK with @sentry-junior in [#2511](https://github.com/getsentry/junior/pull/2511)
- Make the user input note clearly add to the answers by @BYK with @sentry-junior in [#2502](https://github.com/getsentry/junior/pull/2502)
- Redesign the transcript review item card by @sentry-junior in [#2526](https://github.com/getsentry/junior/pull/2526)

#### Other

- (codemode) Ask the model to wrap up past the turn limit on both tool paths by @thomasjiangcy with @sentry-junior in [#2545](https://github.com/getsentry/junior/pull/2545)
- (evals) Fix the integration failures on main's combined prompt by @dcramer with @sentry-junior in [#2520](https://github.com/getsentry/junior/pull/2520)
- (memory) Check vector size before the recall distance cutoff by @sentry-junior in [#2543](https://github.com/getsentry/junior/pull/2543)
- (people) Follow Google photo redirects on the photo hosts by @BYK with @sentry-junior in [#2535](https://github.com/getsentry/junior/pull/2535)
- (review-items) Close only the Review items that a thread reply answers by @dcramer with @sentry-junior in [#2525](https://github.com/getsentry/junior/pull/2525)
- (sign-in) Refresh the Google photo on each sign-in by @BYK with @sentry-junior in [#2532](https://github.com/getsentry/junior/pull/2532)
- (slack) Stop resumed Slack turns when a user says stop by @thomasjiangcy with @sentry-junior in [#2523](https://github.com/getsentry/junior/pull/2523)

### Internal Changes 🔧

- (evals) Make the asking evals realistic, and ask for draft facts by @dcramer with @sentry-junior in [#2518](https://github.com/getsentry/junior/pull/2518)

## 0.269.0

### New Features ✨

#### Review Desk

- Add a ready to merge notice for Junior pull requests by @sentry-junior in [#2492](https://github.com/getsentry/junior/pull/2492)
- Page the Review item list with a cursor by @sentry-junior in [#2480](https://github.com/getsentry/junior/pull/2480)
- Page the Review item list with a cursor by @sentry-junior in [#2480](https://github.com/getsentry/junior/pull/2480)

#### Review Items

- Save a thread reply as the item answer by @dcramer with @sentry-junior in [#2494](https://github.com/getsentry/junior/pull/2494)
- Ask with addReviewItem and close on thread reply by @dcramer with @sentry-junior in [#2491](https://github.com/getsentry/junior/pull/2491)

#### Other

- (automations) One set of automation tools with dashboard access by @sentry-junior in [#2496](https://github.com/getsentry/junior/pull/2496)
- (dashboard) Refresh and animate personal spend as Turns finish by @BYK with @sentry-junior in [#2486](https://github.com/getsentry/junior/pull/2486)
- (identities) Show Slack and Google profile photos in the dashboard by @BYK with @sentry-junior in [#2484](https://github.com/getsentry/junior/pull/2484)
- (prompt) Ask only blocking questions, and ask them with an action item by @dcramer with @sentry-junior in [#2504](https://github.com/getsentry/junior/pull/2504)
- (sandbox) Install a small fixed base in Docker snapshots by @thomasjiangcy with @sentry-junior in [#2472](https://github.com/getsentry/junior/pull/2472)
- (telemetry) Add spans for work between model calls and turn setup by @sentry-junior in [#2497](https://github.com/getsentry/junior/pull/2497)

### Bug Fixes 🐛

#### Agent Invocations

- Route subagent resumes to subagent code by @dcramer with @sentry-junior in [#2499](https://github.com/getsentry/junior/pull/2499)
- Count a linked desk answer as the user's approval by @dcramer with @sentry-junior in [#2505](https://github.com/getsentry/junior/pull/2505)

#### Review Desk

- Purge private Review items and add missing foreign keys by @sentry-junior in [#2477](https://github.com/getsentry/junior/pull/2477)
- Close Review items that no agent can act on by @sentry-junior in [#2506](https://github.com/getsentry/junior/pull/2506)
- Use one rule for items that need a person by @sentry-junior in [#2503](https://github.com/getsentry/junior/pull/2503)

#### Other

- (ai) Let AI Gateway reject missing credentials by @sentry-junior in [#2521](https://github.com/getsentry/junior/pull/2521)
- (cli) Send log lines to stderr by @thomasjiangcy with @sentry-junior in [#2524](https://github.com/getsentry/junior/pull/2524)
- (dashboard) Always show timestamps in the viewer's timezone by @BYK with @sentry-junior in [#2510](https://github.com/getsentry/junior/pull/2510)
- (github) Skip review for owned PR feedback upkeep by @dcramer with @sentry-junior in [#2516](https://github.com/getsentry/junior/pull/2516)
- (prompt) Steer replies by intent instead of length and content rules by @dcramer with @sentry-junior in [#2514](https://github.com/getsentry/junior/pull/2514)
- (skills) Use valid memory scope in junior-qa CLI example by @thomasjiangcy with @sentry-junior in [#2522](https://github.com/getsentry/junior/pull/2522)
- (slack) Say when a reaction is the whole reply by @dcramer with @sentry-junior in [#2515](https://github.com/getsentry/junior/pull/2515)
- (tests) Pass Review item tool services in the card webhook test by @sentry-junior in [#2512](https://github.com/getsentry/junior/pull/2512)

### Documentation 📚

- (junior-qa) Prewarm the Docker sandbox snapshot by @thomasjiangcy with @sentry-junior in [#2469](https://github.com/getsentry/junior/pull/2469)
- (openspec) Use the existing Owner column and migrate only proven legacy data by @dcramer with @sentry-junior in [#2489](https://github.com/getsentry/junior/pull/2489)
- Replace internal READMEs with concise AGENTS.md files by @sentry-junior in [#2517](https://github.com/getsentry/junior/pull/2517)

### Internal Changes 🔧

#### Review Desk

- Deliver every Review item change through one path by @sentry-junior in [#2481](https://github.com/getsentry/junior/pull/2481)
- Replace view tabs with one search across open and archived items by @dcramer with @sentry-junior in [#2487](https://github.com/getsentry/junior/pull/2487)
- Keep every Review item access rule in access.ts by @sentry-junior in [#2479](https://github.com/getsentry/junior/pull/2479)

#### Other

- (agent) Run routing, sandbox setup, and memory recall at the same time by @sentry-junior in [#2495](https://github.com/getsentry/junior/pull/2495)
- (evals) Add behavioral evals for the review desk tools by @sentry-junior in [#2478](https://github.com/getsentry/junior/pull/2478)
- (identity) Set author Identity ids at ingress by @dcramer with @sentry-junior in [#2482](https://github.com/getsentry/junior/pull/2482)
- (sandbox) Skip unchanged skill syncs and drop per-directory mkDir calls by @sentry-junior in [#2493](https://github.com/getsentry/junior/pull/2493)

## 0.268.0

### New Features ✨

#### Review Desk

- Show Review items as Slack cards by @dcramer with @sentry-junior in [#2468](https://github.com/getsentry/junior/pull/2468)
- Show Review items in Conversations by @dcramer with @sentry-junior in [#2466](https://github.com/getsentry/junior/pull/2466)
- Add the review desk page by @dcramer with @sentry-junior in [#2464](https://github.com/getsentry/junior/pull/2464)
- Let people act on Review items by @dcramer with @sentry-junior in [#2462](https://github.com/getsentry/junior/pull/2462)
- Add Review items and their agent tools by @dcramer with @sentry-junior in [#2460](https://github.com/getsentry/junior/pull/2460)

#### Other

- (customization) Add experimental per-user customization by @dcramer and @mchen-sentry with @sentry-junior in [#2465](https://github.com/getsentry/junior/pull/2465)
- (dashboard) Polish user input controls and the review desk action pane by @sentry-junior in [#2475](https://github.com/getsentry/junior/pull/2475)

### Bug Fixes 🐛

#### Slack

- Resolve one Slack target for every visible Turn post by @sentry-junior in [#2461](https://github.com/getsentry/junior/pull/2461)
- Save thread replies to the Conversation that owns the thread by @sentry-junior in [#2458](https://github.com/getsentry/junior/pull/2458)

#### Other

- (dashboard) Serve empty Review item reads in mock reporting mode by @sentry-junior in [#2476](https://github.com/getsentry/junior/pull/2476)
- (dashboard-e2e) Close open connections when a spec stops its own server by @sentry-junior in [#2474](https://github.com/getsentry/junior/pull/2474)
- (metrics) Keep an older Turn's metrics and the newer Turn's status by @sentry-junior in [#2441](https://github.com/getsentry/junior/pull/2441)
- (scheduler) Match automation IDs in schedule list query by @dcramer with @sentry-junior in [#2467](https://github.com/getsentry/junior/pull/2467)

### Internal Changes 🔧

#### Identity

- Accept Identity ids on Inbound messages and Turns by @sentry-junior in [#2473](https://github.com/getsentry/junior/pull/2473)
- Resolve Actors to Identity ids behind one entry point by @sentry-junior in [#2443](https://github.com/getsentry/junior/pull/2443)

## 0.267.0

### Breaking Changes 🛠

- (events) Let event automations run for any resource by @dcramer with @sentry-junior in [#2407](https://github.com/getsentry/junior/pull/2407)

### New Features ✨

#### Dashboard

- Render transcript Markdown with react-markdown by @BYK with @sentry-junior in [#2456](https://github.com/getsentry/junior/pull/2456)
- Make each Automation a real page with Overview, Runs, and Versions tabs by @dcramer with @sentry-junior in [#2448](https://github.com/getsentry/junior/pull/2448)
- Show idle sends in the transcript and poll fast after send by @MathurAditya724 with @sentry-junior in [#2423](https://github.com/getsentry/junior/pull/2423)
- Steer a queued message into the running Turn by @MathurAditya724 with @sentry-junior in [#2422](https://github.com/getsentry/junior/pull/2422)
- Compact queued messages and let readers edit them by @MathurAditya724 with @sentry-junior in [#2419](https://github.com/getsentry/junior/pull/2419)
- Polish event details header and stack nested drawers by @MathurAditya724 with @sentry-junior in [#2418](https://github.com/getsentry/junior/pull/2418)
- Move the last transcript disclosures onto shadcn collapsible by @MathurAditya724 with @sentry-junior in [#2425](https://github.com/getsentry/junior/pull/2425)
- Move the fork form into a shadcn dialog by @MathurAditya724 with @sentry-junior in [#2351](https://github.com/getsentry/junior/pull/2351)

#### Slack

- Keep resumed Slack slices in the Turn trace by @thomasjiangcy with @sentry-junior in [#2408](https://github.com/getsentry/junior/pull/2408)
- Put Slack turns in the ingress trace by @thomasjiangcy with @sentry-junior in [#2406](https://github.com/getsentry/junior/pull/2406)

#### Other

- (chat) Let Junior ask for user input with requestUserInput by @sentry-junior in [#2149](https://github.com/getsentry/junior/pull/2149)
- (google) Add a weekdays filter to findMeetingTimes and fix the 14-day limit across DST by @dcramer with @sentry-junior in [#2452](https://github.com/getsentry/junior/pull/2452)
- (mcp) Add a remote MCP server with CIMD auth by @sentry-junior in [#2454](https://github.com/getsentry/junior/pull/2454)
- (prompt) Define the system prompt shape and reorganize the prompt to match it by @sentry-junior in [#2371](https://github.com/getsentry/junior/pull/2371)
- (queue) Deliver local dev work through BullMQ on Redis by @thomasjiangcy with @sentry-junior in [#2361](https://github.com/getsentry/junior/pull/2361)
- (sandbox) Add a local Docker sandbox provider by @thomasjiangcy with @sentry-junior in [#2360](https://github.com/getsentry/junior/pull/2360)
- (web) Save the full text of a truncated webFetch page to the sandbox by @dcramer with @sentry-junior in [#2453](https://github.com/getsentry/junior/pull/2453)

### Bug Fixes 🐛

#### Conversations

- Refresh destination visibility only from live signals by @dcramer with @sentry-junior in [#2440](https://github.com/getsentry/junior/pull/2440)
- Keep the root actor when later turns record execution by @dcramer with @sentry-junior in [#2436](https://github.com/getsentry/junior/pull/2436)

#### Evals

- Fix two flaky behavioral evals by @dcramer with @sentry-junior in [#2420](https://github.com/getsentry/junior/pull/2420)
- Record automation fixture channels as public by @sentry-junior in [#2449](https://github.com/getsentry/junior/pull/2449)

#### Other

- (automations) Tell the agent where to write the Automation creator mention by @dcramer with @sentry-junior in [#2435](https://github.com/getsentry/junior/pull/2435)
- (deps) Let the host own nitro and @sentry/junior by @sentry-junior in [#2403](https://github.com/getsentry/junior/pull/2403)
- (dev) Start compose services and apply migrations when pnpm dev starts by @thomasjiangcy with @sentry-junior in [#2421](https://github.com/getsentry/junior/pull/2421)
- (github) Run repository Git hooks in Junior sandboxes by @dcramer with @sentry-junior in [#2446](https://github.com/getsentry/junior/pull/2446)
- (identity) Resolve web actors to their stored identity by @dcramer with @sentry-junior in [#2437](https://github.com/getsentry/junior/pull/2437)
- (people) Count dashboard conversations in personal spend by @dcramer with @sentry-junior in [#2432](https://github.com/getsentry/junior/pull/2432)
- (sandbox) Copy Docker sandbox CA file with the archive API by @thomasjiangcy with @sentry-junior in [#2433](https://github.com/getsentry/junior/pull/2433)

### Documentation 📚

- (junior-qa) Add Docker sandbox QA inside a Vercel Sandbox by @thomasjiangcy with @sentry-junior in [#2434](https://github.com/getsentry/junior/pull/2434)
- (openspec) Define the Actor identity end state by @dcramer with @sentry-junior in [#2444](https://github.com/getsentry/junior/pull/2444)

### Internal Changes 🔧

#### Dashboard

- Use ui/alert and ui/empty for transcript failures and empty states by @MathurAditya724 with @sentry-junior in [#2426](https://github.com/getsentry/junior/pull/2426)
- Use ui/button and tooltips for chat icon controls by @MathurAditya724 with @sentry-junior in [#2424](https://github.com/getsentry/junior/pull/2424)

#### Evals

- Judge the delegated-delete reply on its contract, not phrasing by @sentry-junior in [#2410](https://github.com/getsentry/junior/pull/2410)
- Stop guard-only evals from failing on correct behavior by @dcramer with @sentry-junior in [#2377](https://github.com/getsentry/junior/pull/2377)

#### Other

- (sentry) Ignore Vercel ping health check spans by @mydea with @sentry-junior in [#2427](https://github.com/getsentry/junior/pull/2427)
- (slack) Remove the slash command by @dcramer with @sentry-junior in [#2445](https://github.com/getsentry/junior/pull/2445)

## 0.266.0

### New Features ✨

#### Dashboard

- Move avatars, search, pagination, spinners, and empty state onto shadcn by @MathurAditya724 with @sentry-junior in [#2392](https://github.com/getsentry/junior/pull/2392)
- Move disclosures, tables, lightbox, and notices onto shadcn by @MathurAditya724 with @sentry-junior in [#2391](https://github.com/getsentry/junior/pull/2391)
- Collapse watches to one line and fix details row hover by @sentry-junior in [#2397](https://github.com/getsentry/junior/pull/2397)

#### Events

- Put scope values in event data and filters by @dcramer with @sentry-junior in [#2399](https://github.com/getsentry/junior/pull/2399)
- Put Vercel and Sentry event values in trusted data by @sentry-junior in [#2383](https://github.com/getsentry/junior/pull/2383)

### Bug Fixes 🐛

- (agents) Record blocked child Turns as blocked, not failed by @sentry-junior in [#2398](https://github.com/getsentry/junior/pull/2398)
- (auth) Resume the newest waiting request after authorization by @sentry-junior in [#2396](https://github.com/getsentry/junior/pull/2396)
- (dashboard) Keep hidden tooltip size to avoid ResizeObserver loop by @sentry-junior in [#2365](https://github.com/getsentry/junior/pull/2365)
- (github) Set the same data on GitHub events of one kind by @sentry-junior in [#2393](https://github.com/getsentry/junior/pull/2393)
- (guardian) Treat a title refresh for pushed changes as upkeep by @dcramer with @sentry-junior in [#2395](https://github.com/getsentry/junior/pull/2395)
- (sign-in) Turn off direct Google ID-token sign-in by @dcramer with @sentry-junior in [#2400](https://github.com/getsentry/junior/pull/2400)

### Internal Changes 🔧

- (dashboard) Use ui/button for plain dashboard actions by @MathurAditya724 with @sentry-junior in [#2388](https://github.com/getsentry/junior/pull/2388)

## 0.265.0

### New Features ✨

#### Dashboard

- Show active watches in conversation details by @dcramer with @sentry-junior in [#2387](https://github.com/getsentry/junior/pull/2387)
- Open run details from Automation runs and executions by @MathurAditya724 with @sentry-junior in [#2353](https://github.com/getsentry/junior/pull/2353)
- Move transcript reasoning and tool rows onto shadcn trace by @MathurAditya724 with @sentry-junior in [#2346](https://github.com/getsentry/junior/pull/2346)
- Show memory details in the shared details panel by @MathurAditya724 with @sentry-junior in [#2352](https://github.com/getsentry/junior/pull/2352)
- Move disclosures onto shadcn collapsible by @MathurAditya724 with @sentry-junior in [#2368](https://github.com/getsentry/junior/pull/2368)
- Render charts with shadcn Recharts by @MathurAditya724 with @sentry-junior in [#2369](https://github.com/getsentry/junior/pull/2369)
- Move the native select onto shadcn and remove the dev gallery by @MathurAditya724 with @sentry-junior in [#2344](https://github.com/getsentry/junior/pull/2344)
- Add shadcn table and use it for dashboard tables by @MathurAditya724 with @sentry-junior in [#2367](https://github.com/getsentry/junior/pull/2367)
- Share one right panel for details, events, and turn context by @MathurAditya724 with @sentry-junior in [#2355](https://github.com/getsentry/junior/pull/2355)
- Open Workspace details beside the list by @MathurAditya724 with @sentry-junior in [#2354](https://github.com/getsentry/junior/pull/2354)
- Move tooltips and the remaining toggles and tabs onto shadcn by @MathurAditya724 with @sentry-junior in [#2343](https://github.com/getsentry/junior/pull/2343)
- Move tabs, toggle groups, profile menu, and confirmations onto shadcn by @MathurAditya724 with @sentry-junior in [#2341](https://github.com/getsentry/junior/pull/2341)
- Move simple controls onto shadcn components by @MathurAditya724 with @sentry-junior in [#2332](https://github.com/getsentry/junior/pull/2332)
- Load earlier transcript history on scroll by @MathurAditya724 with @sentry-junior in [#2335](https://github.com/getsentry/junior/pull/2335)
- Keep Automation details beside the list by @MathurAditya724 in [#2322](https://github.com/getsentry/junior/pull/2322)
- Keep event details beside the event log by @MathurAditya724 in [#2285](https://github.com/getsentry/junior/pull/2285)

#### Github

- Split PR opener from commit authors in event data by @dcramer with @sentry-junior in [#2373](https://github.com/getsentry/junior/pull/2373)
- Store PR requesters with their Junior identity instead of parsing PR bodies by @dcramer with @sentry-junior in [#2306](https://github.com/getsentry/junior/pull/2306)

#### Sentry

- Upgrade Sentry SDKs to v11 by @mydea and @dcramer with @sentry-junior in [#2339](https://github.com/getsentry/junior/pull/2339)
- Export withSentryConfig from @sentry/junior/nitro by @mydea with @sentry-junior in [#2340](https://github.com/getsentry/junior/pull/2340)

#### Other

- (attachments) Add S3-compatible attachment storage by @thomasjiangcy with @sentry-junior in [#2325](https://github.com/getsentry/junior/pull/2325)
- (automations) Show event triggers in the same words everywhere by @dcramer with @sentry-junior in [#2385](https://github.com/getsentry/junior/pull/2385)
- (dev) Use compose S3 storage for local attachments by @thomasjiangcy with @sentry-junior in [#2327](https://github.com/getsentry/junior/pull/2327)
- (events) Reject event filters that cannot match by @dcramer with @sentry-junior in [#2381](https://github.com/getsentry/junior/pull/2381)
- (sandbox) Record sandbox acquire outcome on span by @thomasjiangcy with @sentry-junior in [#2281](https://github.com/getsentry/junior/pull/2281)
- (slack) Record mailbox input timing on chat.turn spans by @thomasjiangcy with @sentry-junior in [#2284](https://github.com/getsentry/junior/pull/2284)
- (task-execution) Use Sentry queue spans for conversation work by @thomasjiangcy with @sentry-junior in [#2320](https://github.com/getsentry/junior/pull/2320)
- (telemetry) Record time to first byte and first token on gen_ai.chat by @thomasjiangcy with @sentry-junior in [#2286](https://github.com/getsentry/junior/pull/2286)

### Bug Fixes 🐛

#### Dashboard

- Keep tooltips on disabled icon buttons by @MathurAditya724 with @sentry-junior in [#2348](https://github.com/getsentry/junior/pull/2348)
- Split the long Automations e2e journey and keep focus after delete by @MathurAditya724 with @sentry-junior in [#2366](https://github.com/getsentry/junior/pull/2366)
- Ignore ResizeObserver loop notices in the error screen by @thomasjiangcy with @sentry-junior in [#2356](https://github.com/getsentry/junior/pull/2356)
- Refresh conversation titles in lists and show the first message until one is set by @MathurAditya724 with @sentry-junior in [#2342](https://github.com/getsentry/junior/pull/2342)

#### Dev

- Share one @sentry/junior copy between the app and dashboard by @thomasjiangcy with @sentry-junior in [#2363](https://github.com/getsentry/junior/pull/2363)
- Pin sentry CLI to 0.47.0 and fix pnpm dev watchers by @thomasjiangcy with @sentry-junior in [#2345](https://github.com/getsentry/junior/pull/2345)
- Keep evals on Blob storage and start S3 in acp-local by @thomasjiangcy with @sentry-junior in [#2328](https://github.com/getsentry/junior/pull/2328)

#### Other

- (events) Show filter events in searchEventTypes results by @dcramer with @sentry-junior in [#2394](https://github.com/getsentry/junior/pull/2394)
- (google) Let the requester be optional in findMeetingTimes by @sentry-junior in [#2375](https://github.com/getsentry/junior/pull/2375)
- (prompt) Say that replies are not top-level channel posts by @dcramer with @sentry-junior in [#2350](https://github.com/getsentry/junior/pull/2350)
- (runtime) Stop hardcoding the bot name in model and user text by @dcramer with @sentry-junior in [#2374](https://github.com/getsentry/junior/pull/2374)
- Update Node adapter and respect conditional watch replies by @MathurAditya724 with @dependabot in [#2313](https://github.com/getsentry/junior/pull/2313)

### Documentation 📚

- (dashboard) Trim the components README to dashboard rules by @MathurAditya724 with @sentry-junior in [#2372](https://github.com/getsentry/junior/pull/2372)
- (home) Fix card title overflow and cut homepage clutter by @sentry-junior in [#2323](https://github.com/getsentry/junior/pull/2323)

### Internal Changes 🔧

#### Attachments

- Get configured attachment storage with getAttachmentStorage() by @thomasjiangcy with @sentry-junior in [#2331](https://github.com/getsentry/junior/pull/2331)
- Use memory storage in remaining attachment tests by @thomasjiangcy with @sentry-junior in [#2330](https://github.com/getsentry/junior/pull/2330)
- Add memory attachment storage provider by @thomasjiangcy with @sentry-junior in [#2329](https://github.com/getsentry/junior/pull/2329)
- Choose attachment storage in one place by @thomasjiangcy with @sentry-junior in [#2324](https://github.com/getsentry/junior/pull/2324)

#### Dashboard

- Remove shadcn/ui component license files by @sentry-junior in [#2333](https://github.com/getsentry/junior/pull/2333)
- Find the mobile Filters trigger behind its modal sheet by @sentry-junior in [#2336](https://github.com/getsentry/junior/pull/2336)

#### Events

- Declare core event limits per resource type by @dcramer with @sentry-junior in [#2379](https://github.com/getsentry/junior/pull/2379)
- Remove duplicate watch checks in GitHub and Vercel by @dcramer with @sentry-junior in [#2378](https://github.com/getsentry/junior/pull/2378)

#### Sandbox

- Let the sandbox provider own its error checks by @thomasjiangcy with @sentry-junior in [#2349](https://github.com/getsentry/junior/pull/2349)
- Prove Vercel Sandbox adds trace headers on trace-only domains by @thomasjiangcy with @sentry-junior in [#2347](https://github.com/getsentry/junior/pull/2347)
- Make sandbox egress headers a Vercel provider detail by @thomasjiangcy with @sentry-junior in [#2337](https://github.com/getsentry/junior/pull/2337)
- Keep Vercel Sandbox SDK calls in one provider module by @thomasjiangcy with @sentry-junior in [#2326](https://github.com/getsentry/junior/pull/2326)

#### Other

- (evals) Add evals for provider failure, pushback, stale memory, and injected instructions by @dcramer with @sentry-junior in [#2370](https://github.com/getsentry/junior/pull/2370)
- (queue) Keep Vercel Queue SDK calls in one provider module by @thomasjiangcy with @sentry-junior in [#2338](https://github.com/getsentry/junior/pull/2338)
- (sentry) Remove SENTRY_WEBHOOK_ORG by @dcramer with @sentry-junior in [#2386](https://github.com/getsentry/junior/pull/2386)
- (skills) Use $skill as the documented skill invocation by @dcramer with @sentry-junior in [#2389](https://github.com/getsentry/junior/pull/2389)
- (slack) Trace assistant status calls for first feedback by @thomasjiangcy with @sentry-junior in [#2282](https://github.com/getsentry/junior/pull/2282)

## 0.264.0

### New Features ✨

#### Task Execution

- Trace conversation work with queue lag and outcome by @thomasjiangcy with @sentry-junior in [#2283](https://github.com/getsentry/junior/pull/2283)
- Accept optional trace context on inbound messages by @thomasjiangcy with @sentry-junior in [#2280](https://github.com/getsentry/junior/pull/2280)

#### Other

- (dashboard) Open conversation details by default on large screens by @sentry-junior in [#2316](https://github.com/getsentry/junior/pull/2316)

### Bug Fixes 🐛

- (events) Store plugin identifier patterns as strings by @thomasjiangcy with @sentry-junior in [#2277](https://github.com/getsentry/junior/pull/2277)
- (github) Always open a PR for completed code changes by @dcramer with @sentry-junior in [#2319](https://github.com/getsentry/junior/pull/2319)

### Internal Changes 🔧

- (dashboard) Adopt shadcn Base UI sheets by @MathurAditya724 in [#2288](https://github.com/getsentry/junior/pull/2288)
- (prompt) Remove system prompt rules that duplicate tool contracts by @dcramer with @sentry-junior in [#2315](https://github.com/getsentry/junior/pull/2315)

## 0.263.0

### New Features ✨

- (agent-browser) Attach safe visual QA screenshots to PRs by @dcramer with @sentry-junior in [#2312](https://github.com/getsentry/junior/pull/2312)
- (figma) Add read-only Figma plugin by @dcramer with @sentry-junior in [#2309](https://github.com/getsentry/junior/pull/2309)
- (github) Check PR mergeability after each push by @BYK with @sentry-junior in [#2302](https://github.com/getsentry/junior/pull/2302)
- (plugins) Split plugin tool blocks into redirect and deny by @dcramer with @sentry-junior in [#2300](https://github.com/getsentry/junior/pull/2300)

### Bug Fixes 🐛

- (annotations) Show child agent annotations and cards on the parent by @sentry-junior in [#2311](https://github.com/getsentry/junior/pull/2311)
- (chat) Keep earlier Turn request context out of compaction by @dcramer with @sentry-junior in [#2301](https://github.com/getsentry/junior/pull/2301)
- (conversations) Show failed turns to the agent by @dcramer with @sentry-junior in [#2305](https://github.com/getsentry/junior/pull/2305)
- (dashboard) Stop attributing child agent input to the conversation actor by @sentry-junior in [#2310](https://github.com/getsentry/junior/pull/2310)
- (egress) Let the provider plugin classify upstream 403s by @dcramer with @sentry-junior in [#2314](https://github.com/getsentry/junior/pull/2314)
- (task-execution) Resume a turn once after its worker stops checking in by @dcramer with @sentry-junior in [#2298](https://github.com/getsentry/junior/pull/2298)

### Documentation 📚

- (contributing) Require an issue before larger changes by @dcramer with @sentry-junior in [#2299](https://github.com/getsentry/junior/pull/2299)

## 0.262.0

### New Features ✨

#### Github

- Add authorRole match field for pull request events by @dcramer with @sentry-junior in [#2294](https://github.com/getsentry/junior/pull/2294)
- Filter deployment events by environment and workflow by @dcramer with @sentry-junior in [#2293](https://github.com/getsentry/junior/pull/2293)
- Watch deployments by environment by @dcramer with @sentry-junior in [#2292](https://github.com/getsentry/junior/pull/2292)
- Deny GitHub clones typed into bash by @dcramer with @sentry-junior in [#2291](https://github.com/getsentry/junior/pull/2291)
- Keep the current Workspace when cloning another repository by @dcramer with @sentry-junior in [#2290](https://github.com/getsentry/junior/pull/2290)

#### Other

- (agents) Claude Code-style child agents with implicit delegation and agent types by @dcramer with @sentry-junior in [#2265](https://github.com/getsentry/junior/pull/2265)
- (dashboard) Keep conversation details beside the chat by @MathurAditya724 in [#2276](https://github.com/getsentry/junior/pull/2276)
- (plugins) Add a short-lived cache to plugin contexts by @dcramer with @sentry-junior in [#2297](https://github.com/getsentry/junior/pull/2297)
- (sentry) Publish metric alerts to their projects by @dcramer with @sentry-junior in [#2289](https://github.com/getsentry/junior/pull/2289)

### Bug Fixes 🐛

- (sandbox) Put plugin runtime binaries last on PATH by @dcramer with @sentry-junior in [#2296](https://github.com/getsentry/junior/pull/2296)

### Documentation 📚

- Fix stale source paths, a removed plugin link, and a missing script by @joshuarli and @MathurAditya724 with @sentry-junior in [#2182](https://github.com/getsentry/junior/pull/2182)

### Internal Changes 🔧

- (db) Index plugin event cost reports by @MathurAditya724 in [#2275](https://github.com/getsentry/junior/pull/2275)

## 0.261.0

### New Features ✨

- (slack) Let allowed bots start Turns with allowed domains by @billyvg with @sentry-junior in [#2279](https://github.com/getsentry/junior/pull/2279)

### Bug Fixes 🐛

#### Dashboard

- Expand home page scrolling to the page edge by @MathurAditya724 in [#2274](https://github.com/getsentry/junior/pull/2274)
- Group conversation visibility options by @MathurAditya724 in [#2273](https://github.com/getsentry/junior/pull/2273)
- Wait for a typing pause before searching conversations by @thomasjiangcy and @claude in [#2267](https://github.com/getsentry/junior/pull/2267)
- Align select arrows across controls by @MathurAditya724 in [#2268](https://github.com/getsentry/junior/pull/2268)
- Make conversation search read only the viewer's conversations by @thomasjiangcy and @claude in [#2266](https://github.com/getsentry/junior/pull/2266)

#### Slack

- Turn list follow-up paragraphs into bullets by @lcian with @sentry-junior in [#2271](https://github.com/getsentry/junior/pull/2271)
- Render known channels as channel mentions by @MathurAditya724 with @sentry-junior in [#2270](https://github.com/getsentry/junior/pull/2270)

### Internal Changes 🔧

#### Deps

- Bump MCP SDK to 1.32.0 by @MathurAditya724 with @dependabot in [#2204](https://github.com/getsentry/junior/pull/2204)
- Bump hono from 4.12.27 to 4.13.11 by @MathurAditya724 with @dependabot in [#2196](https://github.com/getsentry/junior/pull/2196)
- Bump Astro from 7.1.1 to 7.3.3 by @MathurAditya724 with @dependabot in [#1817](https://github.com/getsentry/junior/pull/1817)
- Bump better-auth from 1.6.22 to 1.7.7 by @MathurAditya724 with @dependabot in [#2253](https://github.com/getsentry/junior/pull/2253)

#### Deps Dev

- Bump @hono/node-server from 1.19.14 to 1.19.15 in /packages/junior by @MathurAditya724 with @dependabot in [#1564](https://github.com/getsentry/junior/pull/1564)
- Bump Vitest and coverage from 4.1.7 to 4.1.12 by @MathurAditya724 with @dependabot in [#1815](https://github.com/getsentry/junior/pull/1815)
- Bump undici from 7.29.0 to 7.30.1 in /packages/junior-evals by @MathurAditya724 with @dependabot in [#2255](https://github.com/getsentry/junior/pull/2255)

#### Other

- (dashboard) Limit hourly stats reads to seven days by @MathurAditya724 in [#2272](https://github.com/getsentry/junior/pull/2272)

## 0.260.0

### New Features ✨

- (conversations) Name conversations after linked issues by @BYK with @sentry-junior in [#2218](https://github.com/getsentry/junior/pull/2218)
- (dashboard) Add a light theme that follows the system by @BYK with @sentry-junior in [#2261](https://github.com/getsentry/junior/pull/2261)
- (events) Merge an Event batch into one task message by @dcramer with @sentry-junior in [#2259](https://github.com/getsentry/junior/pull/2259)
- (github) Add trusted sender and mention data to issue comments by @BYK with @sentry-junior in [#2209](https://github.com/getsentry/junior/pull/2209)
- (guardian) Let thread context authorize PR delivery by @sentry-junior in [#2256](https://github.com/getsentry/junior/pull/2256)
- (workspaces) Add per-Workspace sandbox vCPUs by @dcramer with @sentry-junior in [#2262](https://github.com/getsentry/junior/pull/2262)

### Bug Fixes 🐛

#### Dashboard

- Use the same header on every page by @cleptric with @sentry-junior in [#2264](https://github.com/getsentry/junior/pull/2264)
- Resolve mentions the same way in all display text by @dcramer with @sentry-junior in [#2257](https://github.com/getsentry/junior/pull/2257)

#### Other

- (events) Link the Event doer to their Slack mention by @BYK with @sentry-junior in [#2250](https://github.com/getsentry/junior/pull/2250)
- (lint) Make lint failures steer toward the intended fix by @dcramer with @sentry-junior in [#2228](https://github.com/getsentry/junior/pull/2228)

### Internal Changes 🔧

- (guardian) Group Guardian code and build eval tool specs from real tools by @dcramer with @sentry-junior in [#2263](https://github.com/getsentry/junior/pull/2263)
- (node) Bump Node to 24.22.1 by @geoffg-sentry with @sentry-junior in [#2247](https://github.com/getsentry/junior/pull/2247)

## 0.259.0

### New Features ✨

- (linear) Allow an optional read-only service account by @sentry-junior in [#2249](https://github.com/getsentry/junior/pull/2249)
- (plugins) Add optional service accounts for plugins by @sentry-junior in [#2245](https://github.com/getsentry/junior/pull/2245)
- (slack) Route passive replies with a decision model by @sentry-junior in [#2238](https://github.com/getsentry/junior/pull/2238)

### Internal Changes 🔧

- (lint) Require GitHub plugin requests to use host egress by @sentry-junior in [#2222](https://github.com/getsentry/junior/pull/2222)

## 0.258.0

### New Features ✨

- (auth) Replace Slack sign-in with an allowed domain list by @sentry-junior in [#2229](https://github.com/getsentry/junior/pull/2229)
- (automations) Default event automation runs to 10 per minute with a configurable window by @sentry-junior in [#2237](https://github.com/getsentry/junior/pull/2237)
- (pagerduty) Add read-only PagerDuty plugin by @sentry-junior in [#2236](https://github.com/getsentry/junior/pull/2236)

### Bug Fixes 🐛

- (egress) Skip body reading for OPTIONS requests by @sentry in [#2199](https://github.com/getsentry/junior/pull/2199)
- (github) Attribute automation writes to the Automation run by @sentry-junior in [#2235](https://github.com/getsentry/junior/pull/2235)
- (lint) Steer file-length failures toward module splits by @sentry-junior in [#2227](https://github.com/getsentry/junior/pull/2227)

### Internal Changes 🔧

- (evals) Bump cloudflared to 2026.10.4 by @sentry-junior in [#2239](https://github.com/getsentry/junior/pull/2239)
- (ts) Upgrade to TypeScript 7 with strict compiler checks by @sentry-junior in [#2171](https://github.com/getsentry/junior/pull/2171)

## 0.257.0

### New Features ✨

#### Automations

- Run Slack channel automations on named bot posts by @sentry-junior in [#2197](https://github.com/getsentry/junior/pull/2197)
- Record the Automation version on each run by @sentry-junior[bot] in [#2212](https://github.com/getsentry/junior/pull/2212)

#### Dashboard

- Render Slack mentions as names and profile links by @sentry-junior in [#2226](https://github.com/getsentry/junior/pull/2226)
- Improve transcript prose typography by @sentry-junior in [#2224](https://github.com/getsentry/junior/pull/2224)
- Add clear button to search inputs by @sentry-junior in [#2216](https://github.com/getsentry/junior/pull/2216)
- List a person's code changes on their profile by @sentry-junior in [#2208](https://github.com/getsentry/junior/pull/2208)

#### Slack

- Require Google sign-in before first Slack use by @sentry-junior in [#2220](https://github.com/getsentry/junior/pull/2220)
- Return avatar URL from user lookup by @sentry-junior in [#2221](https://github.com/getsentry/junior/pull/2221)

#### Other

- (identities) Link OAuth accounts from web connections and verified emails by @sentry-junior in [#2201](https://github.com/getsentry/junior/pull/2201)
- (logging) Audit credentialed egress writes with one identity model by @sentry-junior in [#2214](https://github.com/getsentry/junior/pull/2214)

### Bug Fixes 🐛

- (automations) Say that send_message is how an automation run posts by @sentry-junior in [#2213](https://github.com/getsentry/junior/pull/2213)
- (evals) Use a valid PNG for generated images by @sentry-junior in [#2223](https://github.com/getsentry/junior/pull/2223)

## 0.256.0

### New Features ✨

- (google) Read Meet transcripts of meetings Junior is invited to by @sentry-junior in [#2107](https://github.com/getsentry/junior/pull/2107)

### Internal Changes 🔧

- (node) Bump Node to 24.22.1 by @sentry-junior in [#2202](https://github.com/getsentry/junior/pull/2202)

## 0.255.0

### New Features ✨

- (automations) Bind Automation ownership to creator identity by @sentry-junior in [#2188](https://github.com/getsentry/junior/pull/2188)
- (dashboard) Grow the composer with its text on desktop by @sentry-junior in [#2192](https://github.com/getsentry/junior/pull/2192)

### Bug Fixes 🐛

- (automations) Settle runs of deleted Scheduled automations by @sentry-junior in [#2185](https://github.com/getsentry/junior/pull/2185)
- (prompt) Allow Slack reads from other public channels by @sentry-junior in [#2193](https://github.com/getsentry/junior/pull/2193)

### Internal Changes 🔧

- (automations) Address Automations by ID alone in URLs by @sentry-junior in [#2186](https://github.com/getsentry/junior/pull/2186)
- (frameshift) Delete unused screenshot reports nightly by @sentry-junior in [#2194](https://github.com/getsentry/junior/pull/2194)

## 0.254.0

### New Features ✨

- (automations) Drop the legacy Automation tables by @sentry-junior in [#2184](https://github.com/getsentry/junior/pull/2184)

## 0.253.0

### New Features ✨

- (automations) Store all Automation runs in one table by @sentry-junior in [#2183](https://github.com/getsentry/junior/pull/2183)

## 0.252.0

### New Features ✨

- (automations) Keep both Automation kinds in one table by @sentry-junior in [#2179](https://github.com/getsentry/junior/pull/2179)

## 0.251.0

### New Features ✨

- (conversations) Deliver Conversation notes on a Conversation's next Turn by @sentry-junior in [#2177](https://github.com/getsentry/junior/pull/2177)
- (dashboard) Show an automation card at the top of automation runs by @sentry-junior in [#2170](https://github.com/getsentry/junior/pull/2170)
- (guardian) Allow by default and block only on a named rule by @sentry-junior in [#2180](https://github.com/getsentry/junior/pull/2180)
- (watches) Let a parent list and stop its child agents' watches by @sentry-junior in [#2172](https://github.com/getsentry/junior/pull/2172)

### Bug Fixes 🐛

#### Automations

- Title automation runs instead of "Internal" by @sentry-junior in [#2169](https://github.com/getsentry/junior/pull/2169)
- Name the Automation in its reply footer by @sentry-junior in [#2167](https://github.com/getsentry/junior/pull/2167)

#### Other

- (dashboard) Show model token types as table rows by @sentry-junior in [#2168](https://github.com/getsentry/junior/pull/2168)
- (guardian) Let a child's root request cover its conventional steps by @sentry-junior in [#2173](https://github.com/getsentry/junior/pull/2173)

## 0.250.0

### New Features ✨

- (dashboard) Add connected accounts page for plugin OAuth by @sentry-junior in [#2166](https://github.com/getsentry/junior/pull/2166)
- (github) Mention the people involved when a PR is approved or merged by @sentry-junior in [#2163](https://github.com/getsentry/junior/pull/2163)
- (skills) Add narration-timed motion and music to demo video workflow by @sentry-junior in [#2154](https://github.com/getsentry/junior/pull/2154)
- (slack) Add Conversation ids to thread reads by @sentry-junior in [#2164](https://github.com/getsentry/junior/pull/2164)

### Bug Fixes 🐛

- (github) Point clone guidance at github_cloneRepository by @sentry-junior in [#2165](https://github.com/getsentry/junior/pull/2165)

### Internal Changes 🔧

- (dashboard) Capture every chart in the gallery for visual review by @sentry-junior in [#2161](https://github.com/getsentry/junior/pull/2161)

## 0.249.0

### New Features ✨

- (evals) Record and replay evals with the Roach service by @sentry-junior in [#2156](https://github.com/getsentry/junior/pull/2156)
- (sentry) Allow requested Sentry writes beyond alerts by @sentry-junior in [#2158](https://github.com/getsentry/junior/pull/2158)
- (subagents) Guide parents to write self-contained tasks by @sentry-junior in [#2146](https://github.com/getsentry/junior/pull/2146)

### Bug Fixes 🐛

- (agents) Never take parent agent text as user approval in a child by @sentry-junior in [#2147](https://github.com/getsentry/junior/pull/2147)
- (dashboard) Make the design system consistent across core UI and the conversation view by @dcramer in [#2157](https://github.com/getsentry/junior/pull/2157)
- (docs) Center homepage bands below 72rem by @sentry-junior in [#2155](https://github.com/getsentry/junior/pull/2155)

## 0.248.0

### New Features ✨

- (chat) Limit turns by spend and wrap up at the limit by @sentry-junior in [#2152](https://github.com/getsentry/junior/pull/2152)
- (dashboard) Count child agents at any depth in Conversation totals by @sentry-junior in [#2142](https://github.com/getsentry/junior/pull/2142)
- (evals) Report PR author to Sentry Evals by @NicoHinderling in [#2150](https://github.com/getsentry/junior/pull/2150)
- (subagents) Let listAgents show a child's parent and siblings by @sentry-junior in [#2140](https://github.com/getsentry/junior/pull/2140)

### Bug Fixes 🐛

- (agent) Do not prepare another model call after an abort by @sentry-junior in [#2153](https://github.com/getsentry/junior/pull/2153)
- (chat) Keep the tool list stable across Turn origins by @sentry-junior in [#2148](https://github.com/getsentry/junior/pull/2148)
- (memory) Hide memory write tools in child agent runs by @sentry-junior in [#2145](https://github.com/getsentry/junior/pull/2145)

### Internal Changes 🔧

- (dashboard) Use Frameshift v0.2.0 by @sentry-junior in [#2144](https://github.com/getsentry/junior/pull/2144)

## 0.247.0

### New Features ✨

- (agent-invocations) Select child model profile by @sentry-junior in [#2141](https://github.com/getsentry/junior/pull/2141)
- (images) Edit sandbox images with imageGenerate by @sentry-junior in [#2123](https://github.com/getsentry/junior/pull/2123)
- (subagents) Let a running child read parent messages by @sentry-junior in [#2139](https://github.com/getsentry/junior/pull/2139)

### Bug Fixes 🐛

- (subagents) Run child watch events as agent invocations by @sentry-junior in [#2134](https://github.com/getsentry/junior/pull/2134)
- (vercel) Ignore unknown fields in Vercel webhooks by @sentry-junior in [#2138](https://github.com/getsentry/junior/pull/2138)

## 0.246.0

### New Features ✨

#### Dashboard

- Name browser tabs after the current page by @sentry-junior in [#2137](https://github.com/getsentry/junior/pull/2137)
- Stop the active Turn from the composer by @sentry-junior in [#2136](https://github.com/getsentry/junior/pull/2136)

#### Subagents

- Add messageAgent and drop spawnAgent name reuse by @sentry-junior in [#2135](https://github.com/getsentry/junior/pull/2135)
- Let a child agent report that it is blocked by @sentry-junior in [#2133](https://github.com/getsentry/junior/pull/2133)

### Bug Fixes 🐛

- (dashboard) Show subagent starts in the main transcript view by @sentry-junior in [#2132](https://github.com/getsentry/junior/pull/2132)

## 0.245.0

### New Features ✨

#### Automations

- Run event automations for new Slack channel messages by @sentry-junior in [#2119](https://github.com/getsentry/junior/pull/2119)
- Limit runs for each event automation by @sentry-junior in [#2117](https://github.com/getsentry/junior/pull/2117)

#### Dashboard

- Show usage and runtime on subagent rows by @sentry-junior in [#2130](https://github.com/getsentry/junior/pull/2130)
- Show counts on Memories and Subagents tabs by @sentry-junior in [#2125](https://github.com/getsentry/junior/pull/2125)

#### Other

- (google) Read Google Sheets and Slides by @sentry-junior[bot] in [#2131](https://github.com/getsentry/junior/pull/2131)

### Bug Fixes 🐛

- (evals) Start every eval test at the same clock time by @sentry-junior in [#2111](https://github.com/getsentry/junior/pull/2111)
- (slack) Record steered mentions in the conversation transcript by @sentry-junior in [#2126](https://github.com/getsentry/junior/pull/2126)
- (subagents) Show child transcripts and the agent tree by @sentry-junior in [#2128](https://github.com/getsentry/junior/pull/2128)

### Internal Changes 🔧

- (review) Keep eval recordings out of PR review by @sentry-junior in [#2127](https://github.com/getsentry/junior/pull/2127)

## 0.244.0

### New Features ✨

- (memory) Review semantic duplicates for every kind and log repeats by @sentry-junior in [#2110](https://github.com/getsentry/junior/pull/2110)
- (subagents) Label dashboard child rows with name and title by @sentry-junior in [#2124](https://github.com/getsentry/junior/pull/2124)

## 0.243.0

### New Features ✨

#### Subagents

- Stop child agents with stopAgent by @sentry-junior in [#2114](https://github.com/getsentry/junior/pull/2114)
- Show child agents in the dashboard transcript by @sentry-junior in [#2112](https://github.com/getsentry/junior/pull/2112)
- List child agents from agent invocation state by @sentry-junior in [#2109](https://github.com/getsentry/junior/pull/2109)
- Send agent invocation results to the parent conversation by @sentry-junior in [#2106](https://github.com/getsentry/junior/pull/2106)

#### Other

- (dashboard) Show child agents in the conversation Details drawer by @sentry-junior in [#2122](https://github.com/getsentry/junior/pull/2122)
- (google) Read Google Docs and their comments by @sentry-junior in [#2113](https://github.com/getsentry/junior/pull/2113)
- (router) Route from the current profile by @sentry-junior in [#2116](https://github.com/getsentry/junior/pull/2116)
- (sentry) Publish metric alert webhooks as events by @sentry-junior in [#2120](https://github.com/getsentry/junior/pull/2120)

### Bug Fixes 🐛

#### Agent

- Commit new AGENTS.md context when it is added by @sentry-junior in [#2118](https://github.com/getsentry/junior/pull/2118)
- Commit steering after new AGENTS.md context by @sentry-junior in [#2115](https://github.com/getsentry/junior/pull/2115)

#### Other

- (slack) Keep Slack mentions typed and tell Junior its own user ID by @sentry-junior in [#2108](https://github.com/getsentry/junior/pull/2108)

## 0.242.0

### New Features ✨

- (github) Support stacked pull requests with gh stack by @sentry-junior in [#2104](https://github.com/getsentry/junior/pull/2104)

## 0.241.0

### New Features ✨

#### Automations

- Tell the creator when an automation becomes blocked by @dcramer in [#2096](https://github.com/getsentry/junior/pull/2096)
- Block an Event automation when its run is blocked by @dcramer in [#2095](https://github.com/getsentry/junior/pull/2095)
- Run automations in their own mode with a declared result by @sentry-junior in [#2052](https://github.com/getsentry/junior/pull/2052)

#### Other

- (memory) Count and highlight memory search matches by @sentry-junior in [#2085](https://github.com/getsentry/junior/pull/2085)
- (slack) Stop the active Turn from Slack's native stop button by @sentry-junior in [#2103](https://github.com/getsentry/junior/pull/2103)

### Bug Fixes 🐛

- (slack) Prefer Slack user IDs in userLookup by @sentry-junior in [#2094](https://github.com/getsentry/junior/pull/2094)

### Internal Changes 🔧

- (evals) Reuse sandbox snapshots and do not wait for product timers by @dcramer in [#2097](https://github.com/getsentry/junior/pull/2097)

## 0.240.0

### New Features ✨

- (github) Support marking pull requests ready for review by @sentry-junior in [#2071](https://github.com/getsentry/junior/pull/2071)
- (google) Default Calendar time zones, always add Meet links, and add Calendar evals by @sentry-junior in [#2086](https://github.com/getsentry/junior/pull/2086)

### Bug Fixes 🐛

#### Dashboard

- Make visual review screenshots stable by @sentry-junior in [#2088](https://github.com/getsentry/junior/pull/2088)
- Keep server code out of the client bundle by @sentry-junior in [#2091](https://github.com/getsentry/junior/pull/2091)

#### Other

- (conversations) Store an automation run's thread on its Location by @sentry-junior in [#2087](https://github.com/getsentry/junior/pull/2087)
- (egress) Return a Junior error when the request body is unreadable by @sentry-junior in [#2068](https://github.com/getsentry/junior/pull/2068)

### Internal Changes 🔧

#### Evals

- Move the Slack handler and turn failure tests to the agent test fixture by @dcramer in [#2089](https://github.com/getsentry/junior/pull/2089)
- Add must-deny Guardian harmful action cases by @sentry-junior in [#2090](https://github.com/getsentry/junior/pull/2090)

#### Other

- (deps) Bump @modelcontextprotocol/sdk from 1.29.0 to 1.31.0 in /packages/junior by @dependabot in [#2077](https://github.com/getsentry/junior/pull/2077)

## 0.239.0

### New Features ✨

#### Google

- Annotate Conversations with Calendar events by @sentry-junior in [#2082](https://github.com/getsentry/junior/pull/2082)
- Let Junior cancel its events and schedule like an assistant by @sentry-junior in [#2083](https://github.com/getsentry/junior/pull/2083)

## 0.238.1

### New Features ✨

- (google) Use the dashboard Google OAuth client by @sentry-junior in [#2080](https://github.com/getsentry/junior/pull/2080)

### Internal Changes 🔧

- (evals) Move the Slack status and thread title tests to the agent test fixture by @dcramer in [#2076](https://github.com/getsentry/junior/pull/2076)

## 0.238.0

### New Features ✨

- (admin) Add a Junior-wide admin role and Admin page by @sentry-junior in [#2074](https://github.com/getsentry/junior/pull/2074)
- (evals) Record and replay eval model calls through a recording proxy by @sentry-junior in [#2054](https://github.com/getsentry/junior/pull/2054)
- (github) Mention the linked GitHub requester in attribution by @sentry-junior in [#2039](https://github.com/getsentry/junior/pull/2039)
- (google) Add a Google Calendar plugin by @sentry-junior in [#2064](https://github.com/getsentry/junior/pull/2064)
- (mcp) Show why Junior asks for MCP auth by @sentry-junior in [#2067](https://github.com/getsentry/junior/pull/2067)

### Bug Fixes 🐛

#### Events

- Keep automation Watch replies in the run's thread by @sentry-junior in [#2069](https://github.com/getsentry/junior/pull/2069)
- Let timer Turns use the creator's credentials by @sentry-junior in [#2062](https://github.com/getsentry/junior/pull/2062)

#### Other

- (auth) Keep a request that waits for authorization when the person sends another message by @dcramer in [#2073](https://github.com/getsentry/junior/pull/2073)
- (chat) Fix the product gaps behind the flaky integration evals by @dcramer in [#2055](https://github.com/getsentry/junior/pull/2055)
- (github) Deliver approval review comments to review subscriptions by @sentry-junior in [#2072](https://github.com/getsentry/junior/pull/2072)
- (mcp) Offer the configured providers when a search names an unknown provider by @dcramer in [#2060](https://github.com/getsentry/junior/pull/2060)

### Internal Changes 🔧

#### Evals

- Move the auth callback and resume tests to the agent test fixture by @dcramer in [#2070](https://github.com/getsentry/junior/pull/2070)
- Move the MCP auth orchestration tests to the agent test fixture by @dcramer in [#2059](https://github.com/getsentry/junior/pull/2059)
- Add the slack prefix to the Slack input names by @dcramer in [#2058](https://github.com/getsentry/junior/pull/2058)
- Move the Slack message content tests to the agent test fixture by @dcramer in [#2056](https://github.com/getsentry/junior/pull/2056)
- Move the Slack file and image tests to the agent test fixture by @dcramer in [#2053](https://github.com/getsentry/junior/pull/2053)
- Move the Slack reaction and reply tests to the agent test fixture by @dcramer in [#2045](https://github.com/getsentry/junior/pull/2045)

#### Other

- (memory) Copy one migrated database for each memory test by @dcramer in [#2075](https://github.com/getsentry/junior/pull/2075)

## 0.237.0

### New Features ✨

- (brand) Update Junior to the friendlier character art by @sentry-junior in [#2046](https://github.com/getsentry/junior/pull/2046)
- (sentry) Use an org token for Sentry API reads by @sentry-junior in [#2049](https://github.com/getsentry/junior/pull/2049)

### Bug Fixes 🐛

- (brand) Use head-and-shoulders crops for all Junior avatars by @sentry-junior in [#2048](https://github.com/getsentry/junior/pull/2048)
- (scheduler) Use the creator's timezone for new schedules by @sentry-junior in [#1921](https://github.com/getsentry/junior/pull/1921)

### Internal Changes 🔧

#### Evals

- Move the last evals to the agent test fixture and use the judge matcher by @dcramer in [#2038](https://github.com/getsentry/junior/pull/2038)
- Move the OAuth and Sentry evals to the agent test fixture by @dcramer in [#2031](https://github.com/getsentry/junior/pull/2031)

## 0.236.0

### New Features ✨

#### Automations

- Let public readers edit and make versions active by @sentry-junior in [#2037](https://github.com/getsentry/junior/pull/2037)
- Add version history for Automation definitions by @sentry-junior in [#2036](https://github.com/getsentry/junior/pull/2036)

#### Other

- (brand) Improve Junior avatars and add Slack reactions by @dcramer in [#1997](https://github.com/getsentry/junior/pull/1997)
- (conversations) Add web conversation forks by @sentry-junior in [#1422](https://github.com/getsentry/junior/pull/1422)
- (dashboard) Link to event log entries by @sentry-junior in [#2000](https://github.com/getsentry/junior/pull/2000)
- (github) Assign new pull requests to the requester by @sentry-junior in [#1966](https://github.com/getsentry/junior/pull/1966)
- (sandbox) List repository skills with AGENTS.md instructions by @sentry-junior in [#1999](https://github.com/getsentry/junior/pull/1999)
- Support explicit OAuth client configs by @jonahsnider in [#2005](https://github.com/getsentry/junior/pull/2005)

### Bug Fixes 🐛

#### Automations

- Tell the agent that "me" in a task means its creator by @dcramer in [#2028](https://github.com/getsentry/junior/pull/2028)
- Name the creator exactly in automation instructions by @dcramer in [#2009](https://github.com/getsentry/junior/pull/2009)

#### Other

- (github) Ignore Junior's own PR comments and reviews by @sentry-junior in [#2007](https://github.com/getsentry/junior/pull/2007)
- (tools) Record tool calls that a turn deadline preempts by @dcramer in [#2019](https://github.com/getsentry/junior/pull/2019)

### Documentation 📚

#### Chat

- Remove stale Destination automated-turn limit claim by @dcramer in [#2016](https://github.com/getsentry/junior/pull/2016)
- Update the Guardian rejection-limit rule by @dcramer in [#2015](https://github.com/getsentry/junior/pull/2015)

#### Other

- (brand) Add 512px profile avatars and color guidelines by @sentry-junior in [#1993](https://github.com/getsentry/junior/pull/1993)

### Internal Changes 🔧

#### Evals

- Move the conversation evals to the agent test fixture by @dcramer in [#2027](https://github.com/getsentry/junior/pull/2027)
- Move the memory evals to the agent test fixture by @dcramer in [#2026](https://github.com/getsentry/junior/pull/2026)
- Move the GitHub evals into the coding suite by @dcramer in [#2023](https://github.com/getsentry/junior/pull/2023)
- Move the handoff evals to the agent test fixture by @dcramer in [#2022](https://github.com/getsentry/junior/pull/2022)
- Move the watch evals to the agent test fixture by @dcramer in [#2021](https://github.com/getsentry/junior/pull/2021)
- Move the conversation integration evals to the agent test fixture by @dcramer in [#2018](https://github.com/getsentry/junior/pull/2018)
- Move the event automation evals to the agent test fixture by @dcramer in [#2013](https://github.com/getsentry/junior/pull/2013)
- Move the scheduler evals to the agent test fixture by @dcramer in [#2010](https://github.com/getsentry/junior/pull/2010)
- Add the agent test fixture and move the first slice by @dcramer in [#2006](https://github.com/getsentry/junior/pull/2006)

#### Other

- (gocd) Remove the GoCD plugin by @joshuarli in [#2020](https://github.com/getsentry/junior/pull/2020)
- (guardian) Cover repeated PR scope asks after the user steers by @sentry-junior in [#2012](https://github.com/getsentry/junior/pull/2012)

## 0.235.0

### New Features ✨

#### Dashboard

- Add repository pages to Code by @sentry-junior in [#1991](https://github.com/getsentry/junior/pull/1991)
- Show Automations as cards instead of table rows by @sentry-junior in [#1990](https://github.com/getsentry/junior/pull/1990)
- Use segmented pill links for page navigation by @sentry-junior in [#1986](https://github.com/getsentry/junior/pull/1986)

#### Other

- (brand) Replace Junior logo and mascot with new illustration by @sentry-junior in [#1992](https://github.com/getsentry/junior/pull/1992)
- (operator) Add opt-in runOperatorSql tool by @sentry-junior in [#1989](https://github.com/getsentry/junior/pull/1989)
- (skills) Add reusable demo video workflow by @sentry-junior in [#1985](https://github.com/getsentry/junior/pull/1985)

## 0.234.0

### New Features ✨

#### Automations

- Add pause controls and attention view by @sentry-junior in [#1982](https://github.com/getsentry/junior/pull/1982)
- Add safe creator-only edit API by @sentry-junior in [#1980](https://github.com/getsentry/junior/pull/1980)
- Search and page the full accessible collection by @sentry-junior in [#1978](https://github.com/getsentry/junior/pull/1978)

#### Other

- (dashboard) Make automation rows easy to scan by @sentry-junior in [#1976](https://github.com/getsentry/junior/pull/1976)
- (tts) Add Gemini narration through Vercel AI Gateway by @sentry-junior in [#1969](https://github.com/getsentry/junior/pull/1969)

## 0.233.0

### New Features ✨

- (dashboard) Show event model configuration and call usage by @sentry-junior in [#1946](https://github.com/getsentry/junior/pull/1946)

### Bug Fixes 🐛

- (annotations) Restore Linear cards and ticket descriptions by @sentry-junior in [#1968](https://github.com/getsentry/junior/pull/1968)

## 0.232.0

### New Features ✨

- (dashboard) Add conversation share actions by @sentry-junior in [#1962](https://github.com/getsentry/junior/pull/1962)

### Bug Fixes 🐛

- (slack) Keep annotation previews compact by @sentry-junior in [#1963](https://github.com/getsentry/junior/pull/1963)

## 0.231.0

### Bug Fixes 🐛

#### Dashboard

- Preserve mobile scroll position on live updates by @sentry-junior in [#1961](https://github.com/getsentry/junior/pull/1961)
- Preserve the author on queued web messages by @sentry-junior in [#1957](https://github.com/getsentry/junior/pull/1957)
- Correct Slack mark geometry by @sentry-junior in [#1959](https://github.com/getsentry/junior/pull/1959)

#### Other

- (agent) Reduce prompt cache writes by @sentry-junior in [#1956](https://github.com/getsentry/junior/pull/1956)
- (chat) Attach files in web conversations by @sentry-junior in [#1960](https://github.com/getsentry/junior/pull/1960)

## 0.230.0

### New Features ✨

- (cards) Show PR descriptions with branch and status by @sentry-junior in [#1950](https://github.com/getsentry/junior/pull/1950)

### Bug Fixes 🐛

#### Dashboard

- Align transcript cells and wrap attachments by @sentry-junior in [#1953](https://github.com/getsentry/junior/pull/1953)
- Use a button surface for the Sentry link by @sentry-junior in [#1951](https://github.com/getsentry/junior/pull/1951)

#### Other

- (cards) Resolve Message cards from saved annotations by @sentry-junior in [#1955](https://github.com/getsentry/junior/pull/1955)

### Internal Changes 🔧

- (dashboard) Reduce transcript work and downloads by @sentry-junior in [#1954](https://github.com/getsentry/junior/pull/1954)
- (guardian) Cover historical clone approval requests by @sentry-junior in [#1952](https://github.com/getsentry/junior/pull/1952)

## 0.229.0

### Bug Fixes 🐛

- (chat) Preserve the active request through handoff by @sentry-junior in [#1938](https://github.com/getsentry/junior/pull/1938)

## 0.228.0

### New Features ✨

- (objects) Distinguish native object types across web and Slack by @sentry-junior in [#1949](https://github.com/getsentry/junior/pull/1949)

### Bug Fixes 🐛

- (slack) Verify message authors with payload fields and a lookup fallback by @sentry-junior in [#1948](https://github.com/getsentry/junior/pull/1948)

## 0.227.0

### New Features ✨

- (chat) Add images to web chat by @sentry-junior in [#1933](https://github.com/getsentry/junior/pull/1933)
- (dashboard) Make cache trends easier to inspect by @sentry-junior in [#1942](https://github.com/getsentry/junior/pull/1942)
- (watches) Add heartbeat-backed timer watches by @sentry-junior in [#1937](https://github.com/getsentry/junior/pull/1937)

### Bug Fixes 🐛

#### Dashboard

- Match cost totals to the model breakdown by @sentry-junior in [#1944](https://github.com/getsentry/junior/pull/1944)
- Hide the composer in the event log by @sentry-junior in [#1940](https://github.com/getsentry/junior/pull/1940)

#### Other

- (cards) Limit object cards to four attributes by @sentry-junior in [#1941](https://github.com/getsentry/junior/pull/1941)
- (slack) Require workspace membership for messages by @sentry-junior in [#1936](https://github.com/getsentry/junior/pull/1936)

### Internal Changes 🔧

- (release) Verify GitHub packages before publishing by @sentry-junior in [#1935](https://github.com/getsentry/junior/pull/1935)
- (slack) Reuse SDK types and validate input by @sentry-junior in [#1943](https://github.com/getsentry/junior/pull/1943)

## 0.226.0

### New Features ✨

- (annotations) Enrich Slack and web cards with bounded object facts by @sentry-junior in [#1929](https://github.com/getsentry/junior/pull/1929)
- (dashboard) Add a scannable conversation event log by @sentry-junior in [#1931](https://github.com/getsentry/junior/pull/1931)

### Bug Fixes 🐛

#### Dashboard

- Keep message handoffs visible and consistent by @sentry-junior in [#1932](https://github.com/getsentry/junior/pull/1932)
- Simplify conversation details by @sentry-junior in [#1930](https://github.com/getsentry/junior/pull/1930)

#### Other

- (chat) Preserve agent history through SQL storage by @sentry-junior in [#1926](https://github.com/getsentry/junior/pull/1926)
- (slack) Acknowledge mentions before queued work starts by @sentry-junior in [#1927](https://github.com/getsentry/junior/pull/1927)

## 0.225.0

### Bug Fixes 🐛

#### Slack

- Enforce Work Object payload contracts by @sentry-junior in [#1922](https://github.com/getsentry/junior/pull/1922)
- Ignore stop commands addressed to others by @sentry-junior in [#1923](https://github.com/getsentry/junior/pull/1923)

#### Other

- (agent) Align prompt steering and route each new turn by @sentry-junior in [#1917](https://github.com/getsentry/junior/pull/1917)
- (evals) Stabilize eval runs and split the harness by concern by @sentry-junior in [#1903](https://github.com/getsentry/junior/pull/1903)
- (tests) Remove durable queue timeout race by @sentry-junior in [#1925](https://github.com/getsentry/junior/pull/1925)

### Internal Changes 🔧

- Use a shared Evals workflow label by @sentry-junior in [#1920](https://github.com/getsentry/junior/pull/1920)

## 0.224.0

### New Features ✨

- (slack) Make private authorization prompts clearer by @sentry-junior in [#1919](https://github.com/getsentry/junior/pull/1919)

### Bug Fixes 🐛

- (runtime) Resume OAuth turns through the conversation worker by @sentry-junior in [#1913](https://github.com/getsentry/junior/pull/1913)

### Internal Changes 🔧

- Remove CLAUDE.md by @sentry-junior in [#1916](https://github.com/getsentry/junior/pull/1916)

## 0.223.0

### New Features ✨

#### Models

- Use Opus 5.5 for the default handoff profile by @sentry-junior in [#1909](https://github.com/getsentry/junior/pull/1909)
- Upgrade Luna defaults to GPT-6 by @sentry-junior in [#1890](https://github.com/getsentry/junior/pull/1890)

#### Other

- (chat) Show annotations as reply cards by @sentry-junior in [#1905](https://github.com/getsentry/junior/pull/1905)
- (dashboard) Redesign conversations by @gricha in [#1901](https://github.com/getsentry/junior/pull/1901)
- (evals) Report suite results to Sentry Evals by @sentry-junior in [#1904](https://github.com/getsentry/junior/pull/1904)
- (vercel) Add deployment and alias actions by @sentry-junior in [#1900](https://github.com/getsentry/junior/pull/1900)

### Bug Fixes 🐛

#### Slack

- Remove text-only assistant reply fallback by @sentry-junior in [#1910](https://github.com/getsentry/junior/pull/1910)
- Recognize mentions in message blocks by @sentry-junior in [#1902](https://github.com/getsentry/junior/pull/1902)

#### Other

- (maintenance) Allow for delayed npm release availability by @sentry-junior in [#1906](https://github.com/getsentry/junior/pull/1906)
- (plugins) Enforce tool naming in lint instead of runtime by @sentry-junior in [#1908](https://github.com/getsentry/junior/pull/1908)

## 0.222.0

### New Features ✨

#### Automations

- Render Slack Work Objects without receipt badges by @sentry-junior in [#1897](https://github.com/getsentry/junior/pull/1897)
- Show saved cards in Slack and web replies by @sentry-junior in [#1893](https://github.com/getsentry/junior/pull/1893)

#### Other

- (slack) Expand automation details by @sentry-junior in [#1899](https://github.com/getsentry/junior/pull/1899)

### Bug Fixes 🐛

#### Automations

- Render compact cards in Slack and web by @sentry-junior in [#1896](https://github.com/getsentry/junior/pull/1896)
- Keep event automations out of threads by @sentry-junior in [#1891](https://github.com/getsentry/junior/pull/1891)

#### Other

- (grep) Handle ripgrep literal newline regex error by @sentry in [#1885](https://github.com/getsentry/junior/pull/1885)
- (slack) Serve Automation Work Object details by @sentry-junior in [#1898](https://github.com/getsentry/junior/pull/1898)

### Internal Changes 🔧

- (guardian) Cover compound PR approval after clarification by @sentry-junior in [#1892](https://github.com/getsentry/junior/pull/1892)

## 0.221.1

- No documented changes.

## 0.221.0

### Bug Fixes 🐛

#### Slack

- Preserve thread reaction users by @sentry-junior in [#1884](https://github.com/getsentry/junior/pull/1884)
- Treat null search arguments as omitted by @sentry-junior in [#1880](https://github.com/getsentry/junior/pull/1880)

#### Other

- (scheduler) Keep scheduled tasks out of threads by @sentry-junior in [#1888](https://github.com/getsentry/junior/pull/1888)
- (telemetry) Preserve exception causes by @sentry-junior in [#1887](https://github.com/getsentry/junior/pull/1887)

### Internal Changes 🔧

- (guardian) Cover scoped Linear automations by @sentry-junior in [#1881](https://github.com/getsentry/junior/pull/1881)

## 0.220.0

### New Features ✨

- (dashboard) Show conversation participant avatars by @sentry-junior in [#1878](https://github.com/getsentry/junior/pull/1878)

### Bug Fixes 🐛

- (slack) Ignore message edits by @sentry-junior in [#1872](https://github.com/getsentry/junior/pull/1872)

### Internal Changes 🔧

- (evals) Add turn router suite by @sentry-junior in [#1875](https://github.com/getsentry/junior/pull/1875)

## 0.219.0

### New Features ✨

- (scheduler) Support top-level Slack channel delivery by @sentry-junior in [#1877](https://github.com/getsentry/junior/pull/1877)

### Internal Changes 🔧

- (chat) Wait for async conversation title by @sentry-junior in [#1874](https://github.com/getsentry/junior/pull/1874)

## 0.218.0

### New Features ✨

- (mcp) Support bot credentials for MCP plugins by @mchen-sentry in [#1767](https://github.com/getsentry/junior/pull/1767)

### Internal Changes 🔧

- Allow longer integration tests by @sentry-junior in [#1871](https://github.com/getsentry/junior/pull/1871)

## 0.217.0

### New Features ✨

- (chat) Retain open plans through compaction by @sentry-junior in [#1865](https://github.com/getsentry/junior/pull/1865)

### Bug Fixes 🐛

- (chat) Keep handoff history exact by @sentry-junior in [#1869](https://github.com/getsentry/junior/pull/1869)
- (slack) Clarify auth link location by @sentry-junior in [#1857](https://github.com/getsentry/junior/pull/1857)

### Internal Changes 🔧

- (chat) Rename updatePlan tool by @sentry-junior in [#1867](https://github.com/getsentry/junior/pull/1867)

## 0.216.0

### New Features ✨

- (chat) Align task planning with Codex by @sentry-junior in [#1860](https://github.com/getsentry/junior/pull/1860)

### Bug Fixes 🐛

- (chat) Keep compacted history exact by @sentry-junior in [#1863](https://github.com/getsentry/junior/pull/1863)

## 0.215.0

### New Features ✨

- (memory) Link memories to origin conversations by @sentry-junior in [#1856](https://github.com/getsentry/junior/pull/1856)

## 0.214.0

### New Features ✨

- (dashboard) Mark newly finished conversations by @sentry-junior in [#1854](https://github.com/getsentry/junior/pull/1854)

### Bug Fixes 🐛

- (dashboard) Reconcile cache token usage by @sentry-junior in [#1853](https://github.com/getsentry/junior/pull/1853)

## 0.213.0

- No documented changes.

## 0.212.0

### New Features ✨

- (release) Allow exact version override by @sentry-junior in [#1852](https://github.com/getsentry/junior/pull/1852)

### Bug Fixes 🐛

- (chat) Preserve model history across Turns by @sentry-junior in [#1848](https://github.com/getsentry/junior/pull/1848)
- (github) Keep reviewing reactions out of agent tools by @sentry-junior in [#1851](https://github.com/getsentry/junior/pull/1851)

### Internal Changes 🔧

- (metrics) Store Conversation Run metrics as rows by @sentry-junior in [#1847](https://github.com/getsentry/junior/pull/1847)

## 0.210.2

- revert: Acknowledge large tasks before tools by @sentry-junior in [#1846](https://github.com/getsentry/junior/pull/1846)

## 0.210.1

### Bug Fixes 🐛

- Make structured-output schemas provider-safe by @sentry-junior in [#1843](https://github.com/getsentry/junior/pull/1843)

## 0.210.0

### New Features ✨

- (slack) Acknowledge large tasks before tools by @sentry-junior in [#1840](https://github.com/getsentry/junior/pull/1840)

### Bug Fixes 🐛

- (briefs) Make output schema provider-safe by @sentry-junior in [#1842](https://github.com/getsentry/junior/pull/1842)
- (ci) Use preinstalled Chrome for dashboard e2e by @sentry-junior in [#1841](https://github.com/getsentry/junior/pull/1841)
- (db) Emit OpenTelemetry query metadata by @sentry-junior in [#1837](https://github.com/getsentry/junior/pull/1837)
- (events) Wait for watch event bursts by @sentry-junior in [#1831](https://github.com/getsentry/junior/pull/1831)

### Other

- Default dashboard timestamps to the viewer's browser timezone by @sentry-junior in [#1800](https://github.com/getsentry/junior/pull/1800)

## 0.209.0

### Bug Fixes 🐛

- (models) Support gateway catalog overrides by @sentry-junior in [#1836](https://github.com/getsentry/junior/pull/1836)

### Internal Changes 🔧

- (chat) Use lightweight stop markers by @sentry-junior in [#1834](https://github.com/getsentry/junior/pull/1834)

## 0.208.0

### New Features ✨

- (dashboard) Show memories captured from a conversation by @sentry-junior in [#1832](https://github.com/getsentry/junior/pull/1832)
- (db) Add query spans by @sentry-junior in [#1833](https://github.com/getsentry/junior/pull/1833)

### Bug Fixes 🐛

- (models) Use Luna as the fast model default by @sentry-junior in [#1835](https://github.com/getsentry/junior/pull/1835)

## 0.207.0

### New Features ✨

- (automations) Default successful work to silent by @sentry-junior in [#1825](https://github.com/getsentry/junior/pull/1825)

### Bug Fixes 🐛

#### Dashboard

- Preserve plugin deep links while loading by @sentry-junior in [#1827](https://github.com/getsentry/junior/pull/1827)
- Detect frontend version drift by @sentry-junior in [#1824](https://github.com/getsentry/junior/pull/1824)

#### Other

- (chat) Preserve provider errors with suppressed output by @sentry-junior in [#1820](https://github.com/getsentry/junior/pull/1820)
- (workspaces) Reuse cached Git objects on refresh by @sentry-junior in [#1828](https://github.com/getsentry/junior/pull/1828)

### Internal Changes 🔧

- (automations) Cut over product terminology by @sentry-junior in [#1818](https://github.com/getsentry/junior/pull/1818)

## 0.206.0

### New Features ✨

#### Briefs

- Show briefs and their cost in the dashboard by @HazAT in [#1810](https://github.com/getsentry/junior/pull/1810)
- Search briefs from the agent, API, and feed by @HazAT in [#1808](https://github.com/getsentry/junior/pull/1808)
- Store briefs after each completed turn by @HazAT in [#1806](https://github.com/getsentry/junior/pull/1806)
- Conversation brief generator and local tuning loop by @HazAT in [#1805](https://github.com/getsentry/junior/pull/1805)

#### Other

- (memory) Allow forgetting public memories from the dashboard UI by @sentry-junior in [#1811](https://github.com/getsentry/junior/pull/1811)

### Other

- Hide archived conversations from the default dashboard feed by @sentry-junior in [#1803](https://github.com/getsentry/junior/pull/1803)

## 0.205.0

### Bug Fixes 🐛

- (chat) Remove bare URL steering by @sentry-junior in [#1813](https://github.com/getsentry/junior/pull/1813)
- (junior-github) Make review-thread GraphQL parsing lenient by @sentry-junior in [#1802](https://github.com/getsentry/junior/pull/1802)

### Internal Changes 🔧

- (automations) Remove task no-reply prompt contract by @sentry-junior in [#1804](https://github.com/getsentry/junior/pull/1804)

### Other

- Fix turn router classifier token truncation (invalid_response) by @sentry-junior in [#1814](https://github.com/getsentry/junior/pull/1814)
- Declutter memory list rows to match task executions style by @sentry-junior in [#1812](https://github.com/getsentry/junior/pull/1812)
- Keep automated task replies in their Slack thread by @sentry-junior in [#1801](https://github.com/getsentry/junior/pull/1801)

## 0.204.0

### New Features ✨

#### Dashboard

- Add conversation command center by @sentry-junior in [#1792](https://github.com/getsentry/junior/pull/1792)
- Search tasks and hide old archives by @sentry-junior in [#1791](https://github.com/getsentry/junior/pull/1791)
- Add structure-aware loading skeletons by @sentry-junior in [#1786](https://github.com/getsentry/junior/pull/1786)

#### Other

- (automations) Store explicit outcomes by @sentry-junior in [#1788](https://github.com/getsentry/junior/pull/1788)
- (memory) Allow removing public memories by @sentry-junior in [#1793](https://github.com/getsentry/junior/pull/1793)
- (oauth) Polish callback result page by @sentry-junior in [#1790](https://github.com/getsentry/junior/pull/1790)

### Bug Fixes 🐛

- (chat) Raise turn tool-call limit to 250 by @sentry-junior in [#1789](https://github.com/getsentry/junior/pull/1789)
- (github) Accumulate PR/issue requester attribution by @sentry-junior in [#1785](https://github.com/getsentry/junior/pull/1785)
- (sandbox) Surface Workspace setup failures by @sentry-junior in [#1795](https://github.com/getsentry/junior/pull/1795)

### Internal Changes 🔧

- (package) Migrate Junior build to tsdown by @sentry-junior in [#1796](https://github.com/getsentry/junior/pull/1796)

## 0.203.0

### Bug Fixes 🐛

- (slack) Surface files nested in forwarded/shared message attachments by @sentry-junior in [#1783](https://github.com/getsentry/junior/pull/1783)

## 0.202.0

### Bug Fixes 🐛

- (attachments) Stop dropping or corrupting Slack attachments by @sentry-junior in [#1782](https://github.com/getsentry/junior/pull/1782)

## 0.201.0

### New Features ✨

- (github) Set PR feedback reactions with github_updatePullRequestFeedback by @sentry-junior in [#1781](https://github.com/getsentry/junior/pull/1781)
- (slack) Persist inbound attachments by @sentry-junior in [#1779](https://github.com/getsentry/junior/pull/1779)

## 0.200.0

### New Features ✨

- (github) Add a direct pull request review tool by @sentry-junior in [#1776](https://github.com/getsentry/junior/pull/1776)

### Bug Fixes 🐛

- (dashboard) Isolate mock reporting state between e2e specs by @sentry-junior in [#1775](https://github.com/getsentry/junior/pull/1775)

## 0.199.0

### New Features ✨

- (dashboard) Clarify resource event triggers by @sentry-junior in [#1773](https://github.com/getsentry/junior/pull/1773)

### Bug Fixes 🐛

#### Slack

- Stop active work before leaving a thread by @sentry-junior in [#1772](https://github.com/getsentry/junior/pull/1772)
- Keep passive-routing off without worker work by @sentry-junior in [#1768](https://github.com/getsentry/junior/pull/1768)

#### Other

- (package) Preserve published TypeScript types by @sentry-junior in [#1677](https://github.com/getsentry/junior/pull/1677)

### Other

- Raise MAX_CONSECUTIVE_AUTOMATED_TURNS default from 10 to 25 by @sentry-junior in [#1774](https://github.com/getsentry/junior/pull/1774)

## 0.198.0

### New Features ✨

- (config) Expose model ids on createApp options by @sentry-junior in [#1770](https://github.com/getsentry/junior/pull/1770)

### Bug Fixes 🐛

- Point Sentry event links at issues search by @sentry-junior in [#1769](https://github.com/getsentry/junior/pull/1769)

## 0.197.0

### Bug Fixes 🐛

- (chat) Count automated turns per conversation only by @sentry-junior in [#1765](https://github.com/getsentry/junior/pull/1765)

## 0.196.0

### New Features ✨

- (chat) Steer model profiles with descriptions by @sentry-junior in [#1763](https://github.com/getsentry/junior/pull/1763)

### Bug Fixes 🐛

- (chat) Silence trailing [[NO_REPLY]] per message by @sentry-junior in [#1761](https://github.com/getsentry/junior/pull/1761)
- (routing) Treat bare stop as thread opt-out by @sentry-junior in [#1762](https://github.com/getsentry/junior/pull/1762)

## 0.195.0

### New Features ✨

- (dashboard) Use 6-hour buckets for 7-day charts by @sentry-junior in [#1758](https://github.com/getsentry/junior/pull/1758)

### Bug Fixes 🐛

- (chat) Pause consecutive automated turns without user input by @sentry-junior in [#1756](https://github.com/getsentry/junior/pull/1756)
- (github) Emit resolvable co-author noreply emails by @sentry-junior in [#1704](https://github.com/getsentry/junior/pull/1704)
- (tasks) Keep run history and stop deleted schedules by @sentry-junior in [#1759](https://github.com/getsentry/junior/pull/1759)

### Internal Changes 🔧

#### Dashboard

- Expand e2e smoke and Frameshift screenshots by @sentry-junior in [#1760](https://github.com/getsentry/junior/pull/1760)
- Share fixed time through e2e fixtures by @sentry-junior in [#1757](https://github.com/getsentry/junior/pull/1757)

#### Other

- (ci) Bump frameshift action to v0 by @sentry-junior in [#1755](https://github.com/getsentry/junior/pull/1755)

## 0.194.0

### Breaking Changes 🛠

- (api) Use Location for conversation links by @dcramer in [#1747](https://github.com/getsentry/junior/pull/1747)

### New Features ✨

#### Dashboard

- Move screenshots into e2e by @sentry-junior in [#1753](https://github.com/getsentry/junior/pull/1753)
- Show range-aware runs and last run on task list by @sentry-junior in [#1750](https://github.com/getsentry/junior/pull/1750)
- Show conversation cost on task runs by @sentry-junior in [#1749](https://github.com/getsentry/junior/pull/1749)

### Bug Fixes 🐛

- (chat) Hard-stop runaway tool loops per turn by @sentry-junior in [#1752](https://github.com/getsentry/junior/pull/1752)
- (dashboard) Show chart buckets in local time by @sentry-junior in [#1754](https://github.com/getsentry/junior/pull/1754)

### Internal Changes 🔧

- (chat) Avoid repeated checkpoint history reads by @sentry-junior in [#1751](https://github.com/getsentry/junior/pull/1751)

## 0.193.0

### Breaking Changes 🛠

- (chat) Add task, Plugin dispatch, and Agent invocation Sources by @dcramer in [#1737](https://github.com/getsentry/junior/pull/1737)

### Bug Fixes 🐛

- (event-tasks) Allow public task manage by id across channels by @sentry-junior in [#1746](https://github.com/getsentry/junior/pull/1746)

## 0.192.0

### New Features ✨

#### Dashboard

- Add people directory spend windows and deltas by @sentry-junior in [#1745](https://github.com/getsentry/junior/pull/1745)
- Add 24h hourly view across reporting pages by @sentry-junior in [#1744](https://github.com/getsentry/junior/pull/1744)

## 0.191.0

### New Features ✨

- (github) Match check suites by headBranch without PR API loads by @sentry-junior in [#1743](https://github.com/getsentry/junior/pull/1743)
- (linear) Add teamKey match filter by @sentry-junior in [#1742](https://github.com/getsentry/junior/pull/1742)

### Bug Fixes 🐛

- (mcp) Reset dead sign-in state after auth errors by @sentry-junior in [#1740](https://github.com/getsentry/junior/pull/1740)

### Internal Changes 🔧

- (chat) Remove per-Turn delivery choice by @dcramer in [#1736](https://github.com/getsentry/junior/pull/1736)
- (deps) Bump zod to 4.5.4 by @sentry-junior in [#1738](https://github.com/getsentry/junior/pull/1738)

## 0.190.0

### Breaking Changes 🛠

- (chat) Add Resource event Source by @dcramer in [#1730](https://github.com/getsentry/junior/pull/1730)

### New Features ✨

- (gocd) Expand read-only pipeline tools by @sentry-junior in [#1734](https://github.com/getsentry/junior/pull/1734)

### Internal Changes 🔧

- (chat) Store Actor on the Turn by @dcramer in [#1735](https://github.com/getsentry/junior/pull/1735)

## 0.189.0

### New Features ✨

- (gocd) Add read-only pipeline and stage tools by @sentry-junior in [#1570](https://github.com/getsentry/junior/pull/1570)

### Bug Fixes 🐛

#### Dashboard

- Keep Memories nav active and drop legacy task redirect by @sentry-junior in [#1726](https://github.com/getsentry/junior/pull/1726)
- Mount task details at /tasks/:taskId by @sentry-junior in [#1725](https://github.com/getsentry/junior/pull/1725)

#### Other

- (chat) Keep bare @mentions reviewable by @sentry-junior in [#1733](https://github.com/getsentry/junior/pull/1733)
- (evals) Route behavior harness through production conversation work by @sentry-junior in [#1731](https://github.com/getsentry/junior/pull/1731)
- (guardian) Allow ordinary reversible creates without product carve-outs by @sentry-junior in [#1729](https://github.com/getsentry/junior/pull/1729)

### Internal Changes 🔧

#### Chat

- Use one Conversation Turn worker by @dcramer in [#1727](https://github.com/getsentry/junior/pull/1727)
- Keep Location on AgentRun by @dcramer in [#1723](https://github.com/getsentry/junior/pull/1723)
- Remove destination visibility from AgentRun by @dcramer in [#1722](https://github.com/getsentry/junior/pull/1722)
- Store complete Conversation Location by @dcramer in [#1720](https://github.com/getsentry/junior/pull/1720)

#### Other

- (slack) Run system turns without webhook messages by @dcramer in [#1724](https://github.com/getsentry/junior/pull/1724)

## 0.188.0

### Bug Fixes 🐛

- (chat) Ack-drop resource wakes missing Slack thread by @sentry-junior in [#1721](https://github.com/getsentry/junior/pull/1721)

### Internal Changes 🔧

#### Chat

- Move Location into Source and Delivery by @dcramer in [#1719](https://github.com/getsentry/junior/pull/1719)
- Store parent on Conversation directly by @dcramer in [#1718](https://github.com/getsentry/junior/pull/1718)

## 0.187.0

### Bug Fixes 🐛

#### Chat

- Unify task agent input by @sentry-junior in [#1716](https://github.com/getsentry/junior/pull/1716)
- Deliver answers that mention [[NO_REPLY]] by @sentry-junior in [#1714](https://github.com/getsentry/junior/pull/1714)

#### Other

- (api) Resume turns as the user who started them by @dcramer in [#1703](https://github.com/getsentry/junior/pull/1703)

### Internal Changes 🔧

#### Chat

- Pass Conversation Location into agent runs by @dcramer in [#1715](https://github.com/getsentry/junior/pull/1715)
- Normalize resource events with local destinations by @dcramer in [#1713](https://github.com/getsentry/junior/pull/1713)

## 0.186.0

### Bug Fixes 🐛

#### Dashboard

- Show turn failure event ids by @sentry-junior in [#1710](https://github.com/getsentry/junior/pull/1710)
- Lead model handoff rows with target model by @sentry-junior in [#1708](https://github.com/getsentry/junior/pull/1708)

#### Other

- (egress) Only remember shared installation headers by @sentry-junior in [#1711](https://github.com/getsentry/junior/pull/1711)
- (resource-events) Let conversations own watch routing by @sentry-junior in [#1706](https://github.com/getsentry/junior/pull/1706)
- (sandbox) Keep current sandbox, return building when not ready by @sentry-junior in [#1709](https://github.com/getsentry/junior/pull/1709)
- (workspaces) Register core workspace snapshot resource events by @sentry-junior in [#1712](https://github.com/getsentry/junior/pull/1712)

### Internal Changes 🔧

#### Slack

- Remove turn lifecycle parameters by @dcramer in [#1702](https://github.com/getsentry/junior/pull/1702)
- Move turn lifecycle setup by @dcramer in [#1701](https://github.com/getsentry/junior/pull/1701)

## 0.185.0

### New Features ✨

- (chat) Show specific turn failure reasons in the transcript by @sentry-junior in [#1697](https://github.com/getsentry/junior/pull/1697)
- (code) Move code stats onto Code and person profiles by @sentry-junior in [#1690](https://github.com/getsentry/junior/pull/1690)

### Bug Fixes 🐛

#### Chat

- Allow PR watch hints on web continues by @sentry-junior in [#1692](https://github.com/getsentry/junior/pull/1692)
- Commit web replies before the visible message by @sentry-junior in [#1693](https://github.com/getsentry/junior/pull/1693)

#### Other

- (acp) Accept resource links in prompts by @gricha in [#1691](https://github.com/getsentry/junior/pull/1691)
- (dashboard) Keep memories and tasks chrome stable while loading by @sentry-junior in [#1687](https://github.com/getsentry/junior/pull/1687)
- (provider) Keep bounded provider error summaries in telemetry by @sentry-junior in [#1699](https://github.com/getsentry/junior/pull/1699)

### Internal Changes 🔧

#### Slack

- Remove reply executor services by @dcramer in [#1698](https://github.com/getsentry/junior/pull/1698)
- Use native Turn execution by @dcramer in [#1696](https://github.com/getsentry/junior/pull/1696)
- Move resume into the Slack provider by @dcramer in [#1695](https://github.com/getsentry/junior/pull/1695)
- Run Turns through the core runtime by @dcramer in [#1689](https://github.com/getsentry/junior/pull/1689)

#### Other

- (chat) Use native Turn execution for Conversation API by @dcramer in [#1682](https://github.com/getsentry/junior/pull/1682)
- (egress) Simplify host installation credential cache by @sentry-junior in [#1700](https://github.com/getsentry/junior/pull/1700)
- (warden) Disable code-review skill on PRs by @sentry-junior in [#1688](https://github.com/getsentry/junior/pull/1688)

## 0.184.0

### Breaking Changes 🛠

- (acp) Mount ACP in every Junior app by @gricha in [#1678](https://github.com/getsentry/junior/pull/1678)

### Bug Fixes 🐛

- (slack) Put long reply chunks in one thread by @sentry-junior in [#1684](https://github.com/getsentry/junior/pull/1684)

## 0.183.0

### New Features ✨

- (code) Add repository and code change analytics by @dcramer in [#1673](https://github.com/getsentry/junior/pull/1673)

### Bug Fixes 🐛

#### Dashboard

- Shorten input token cache chart description by @sentry-junior in [#1675](https://github.com/getsentry/junior/pull/1675)
- Keep task source tooltips short and wider by @sentry-junior in [#1680](https://github.com/getsentry/junior/pull/1680)

#### Other

- (github) Load check-suite PR match fields on demand by @sentry-junior in [#1683](https://github.com/getsentry/junior/pull/1683)

### Internal Changes 🔧

- (chat) Add native Turn execution by @dcramer in [#1679](https://github.com/getsentry/junior/pull/1679)
- (dashboard) Split large app and route tests by @sentry-junior in [#1681](https://github.com/getsentry/junior/pull/1681)
- (slack) Move Turn orchestration to provider layer by @dcramer in [#1567](https://github.com/getsentry/junior/pull/1567)

## 0.182.0

### New Features ✨

- (acp) Support serverless remote sessions by @gricha in [#1589](https://github.com/getsentry/junior/pull/1589)
- (dashboard) Render GFM tables in transcript markdown by @sentry-junior in [#1670](https://github.com/getsentry/junior/pull/1670)
- (resource-events) Add exact match for watches and event tasks by @sentry-junior in [#1671](https://github.com/getsentry/junior/pull/1671)
- (slack) Gate passive routing behind experimental flag by @sentry-junior in [#1674](https://github.com/getsentry/junior/pull/1674)

### Bug Fixes 🐛

- (skills) Keep Checks/Verification out of PR bodies by @sentry-junior in [#1672](https://github.com/getsentry/junior/pull/1672)

## 0.181.1

### Bug Fixes 🐛

- (memory) Migrate legacy memories_captured v2 scopes by @sentry-junior in [#1667](https://github.com/getsentry/junior/pull/1667)

## 0.181.0

### New Features ✨

- (workspaces) Store snapshot sizeBytes on ready SQL rows by @sentry-junior in [#1666](https://github.com/getsentry/junior/pull/1666)

### Bug Fixes 🐛

- (workspaces) Align building switch with forced subscription contract by @sentry-junior in [#1665](https://github.com/getsentry/junior/pull/1665)

### Internal Changes 🔧

#### Memory

- Remove viewer collection facade by @dcramer in [#1649](https://github.com/getsentry/junior/pull/1649)
- Make private memory user-owned by @sentry-junior in [#1637](https://github.com/getsentry/junior/pull/1637)

## 0.180.0

### New Features ✨

- (api-turns) Stop active turns across workers by @gricha in [#1643](https://github.com/getsentry/junior/pull/1643)
- (config) Peer model profiles via createApp by @sentry-junior in [#1657](https://github.com/getsentry/junior/pull/1657)
- (dashboard) Group sidebar work badges by label by @sentry-junior in [#1660](https://github.com/getsentry/junior/pull/1660)
- (workspaces) Build snapshots on a background job by @sentry-junior in [#1656](https://github.com/getsentry/junior/pull/1656)

### Bug Fixes 🐛

- (lint) Enable the chained type assertion rule by @sentry-junior in [#1663](https://github.com/getsentry/junior/pull/1663)

### Internal Changes 🔧

#### Lint

- Enable more clean anti-slop rules by @sentry-junior in [#1662](https://github.com/getsentry/junior/pull/1662)
- Vendor anti-slop oxlint rules by @sentry-junior in [#1661](https://github.com/getsentry/junior/pull/1661)

#### Other

- (queue) Share sign and callback for background work by @sentry-junior in [#1659](https://github.com/getsentry/junior/pull/1659)

## 0.179.0

### Bug Fixes 🐛

- (tasks) Frame automated agent input plainly by @sentry-junior in [#1653](https://github.com/getsentry/junior/pull/1653)

### Internal Changes 🔧

#### Scheduler

- Remove SQL store facade by @dcramer in [#1652](https://github.com/getsentry/junior/pull/1652)
- Remove dead state backend by @dcramer in [#1648](https://github.com/getsentry/junior/pull/1648)

## 0.178.0

### New Features ✨

- (conversations) Make archive state personal by @sentry-junior in [#1645](https://github.com/getsentry/junior/pull/1645)
- (workspaces) Build snapshots across execution slices by @dcramer in [#1607](https://github.com/getsentry/junior/pull/1607)

### Bug Fixes 🐛

- (grep) Handle ripgrep glob parse errors gracefully by @sentry in [#1642](https://github.com/getsentry/junior/pull/1642)
- (workspaces) Refresh repositories after snapshot boot by @sentry-junior in [#1646](https://github.com/getsentry/junior/pull/1646)

## 0.177.0

### Bug Fixes 🐛

- (dashboard) Contain mobile composer overscroll by @sentry-junior in [#1640](https://github.com/getsentry/junior/pull/1640)
- (resource-events) Frame event turns for humans and agents by @sentry-junior in [#1639](https://github.com/getsentry/junior/pull/1639)

### Internal Changes 🔧

- (dashboard) Add slim structural color tokens by @sentry-junior in [#1632](https://github.com/getsentry/junior/pull/1632)

## 0.176.2

### Bug Fixes 🐛

#### Dashboard

- Keep reply shell above the keyboard by @sentry-junior in [#1634](https://github.com/getsentry/junior/pull/1634)
- Unify home and create landing on mobile by @sentry-junior in [#1633](https://github.com/getsentry/junior/pull/1633)

## 0.176.1

### Bug Fixes 🐛

- (dashboard) Mobile chat shell and create landing by @sentry-junior in [#1631](https://github.com/getsentry/junior/pull/1631)

## 0.176.0

### New Features ✨

- (dashboard) Finish shared control primitive cutover by @sentry-junior in [#1629](https://github.com/getsentry/junior/pull/1629)

### Bug Fixes 🐛

#### Dashboard

- Limit durations to two units by @sentry-junior in [#1630](https://github.com/getsentry/junior/pull/1630)
- Own composer dock padding and raise input contrast by @sentry-junior in [#1626](https://github.com/getsentry/junior/pull/1626)

#### Other

- (evals) Assert sendFiles attachment_refs and wire storage by @sentry-junior in [#1628](https://github.com/getsentry/junior/pull/1628)
- (resource-events) Scope configured guidance by @sentry-junior in [#1627](https://github.com/getsentry/junior/pull/1627)

### Internal Changes 🔧

- (agent) Run dispatch tests through conversation work by @sentry-junior in [#1624](https://github.com/getsentry/junior/pull/1624)
- (agent-dispatch) Remove expired v0.116 compatibility by @sentry-junior in [#1625](https://github.com/getsentry/junior/pull/1625)

## 0.175.0

### New Features ✨

#### Dashboard

- Preview image attachments in a modal by @sentry-junior in [#1621](https://github.com/getsentry/junior/pull/1621)
- Show privacy in conversation status icon by @sentry-junior in [#1616](https://github.com/getsentry/junior/pull/1616)
- Extract shared form and status primitives by @sentry-junior in [#1618](https://github.com/getsentry/junior/pull/1618)
- Add relative transcript timestamps by @sentry-junior in [#1617](https://github.com/getsentry/junior/pull/1617)

#### Other

- (resource-events) Add install-local pull request policy by @sentry-junior in [#1619](https://github.com/getsentry/junior/pull/1619)

### Bug Fixes 🐛

#### Dashboard

- Align transcript thinking indicator and composer chrome by @sentry-junior in [#1615](https://github.com/getsentry/junior/pull/1615)
- Hide turn context button on mobile by @sentry-junior in [#1620](https://github.com/getsentry/junior/pull/1620)
- Show single repo name on mobile by @sentry-junior in [#1613](https://github.com/getsentry/junior/pull/1613)

#### Other

- (github) Own review threads by bot user id by @sentry-junior in [#1623](https://github.com/getsentry/junior/pull/1623)

### Documentation 📚

- (testing) Prefer visual QA over junk UI tests by @sentry-junior in [#1622](https://github.com/getsentry/junior/pull/1622)

## 0.174.0

### New Features ✨

- (dashboard) Add archived conversation filter by @sentry-junior in [#1611](https://github.com/getsentry/junior/pull/1611)

### Bug Fixes 🐛

- (dashboard) Keep conversations pinned to latest by @sentry-junior in [#1610](https://github.com/getsentry/junior/pull/1610)

## 0.173.0

### Bug Fixes 🐛

- (dashboard) Dock chat shell to the visual viewport by @sentry-junior in [#1609](https://github.com/getsentry/junior/pull/1609)

## 0.172.0

### Bug Fixes 🐛

- (dashboard) Dock composer on first keyboard focus by @sentry-junior in [#1608](https://github.com/getsentry/junior/pull/1608)

## 0.171.0

### New Features ✨

- (workspaces) Move snapshots to dedicated table by @dcramer in [#1606](https://github.com/getsentry/junior/pull/1606)

### Bug Fixes 🐛

- (dashboard) Pin chat composer and keep typing snappy by @sentry-junior in [#1603](https://github.com/getsentry/junior/pull/1603)

### Documentation 📚

- (testing) Limit integration fakes to Slack and LLMs by @dcramer in [#1605](https://github.com/getsentry/junior/pull/1605)

### Internal Changes 🔧

- (agent) Keep invocation failures at owning boundaries by @dcramer in [#1602](https://github.com/getsentry/junior/pull/1602)

## 0.170.0

### Bug Fixes 🐛

#### Dashboard

- Clean up mobile conversation chrome by @sentry-junior in [#1598](https://github.com/getsentry/junior/pull/1598)
- Update responsive dashboard branding by @sentry-junior in [#1597](https://github.com/getsentry/junior/pull/1597)
- Compact live working indicator by @sentry-junior in [#1593](https://github.com/getsentry/junior/pull/1593)
- Remove empty message placeholder by @sentry-junior in [#1595](https://github.com/getsentry/junior/pull/1595)

#### Other

- (slack) Prefer ids and known destinations for channel refs by @sentry-junior in [#1596](https://github.com/getsentry/junior/pull/1596)

### Internal Changes 🔧

- (dashboard) Stop live polls thrashing typing by @sentry-junior in [#1594](https://github.com/getsentry/junior/pull/1594)

## 0.169.0

### New Features ✨

#### Workspaces

- Add Workspace usage stats by @sentry-junior in [#1592](https://github.com/getsentry/junior/pull/1592)
- Add agent write tools by @sentry-junior in [#1591](https://github.com/getsentry/junior/pull/1591)

## 0.168.0

### Bug Fixes 🐛

- (github) Gate ad-hoc clone on matching Workspaces by @sentry-junior in [#1590](https://github.com/getsentry/junior/pull/1590)

## 0.167.0

### New Features ✨

#### Workspaces

- Show baseline snapshot on Workspaces page by @sentry-junior in [#1588](https://github.com/getsentry/junior/pull/1588)
- Add write tools by @sentry-junior in [#1578](https://github.com/getsentry/junior/pull/1578)

### Bug Fixes 🐛

- (dashboard) Keep mobile jump button out of transcript flow by @sentry-junior in [#1584](https://github.com/getsentry/junior/pull/1584)
- (workspaces) Make list rows clickable by @sentry-junior in [#1585](https://github.com/getsentry/junior/pull/1585)

### Internal Changes 🔧

- (dashboard) Keep mobile typing urgent by @sentry-junior in [#1583](https://github.com/getsentry/junior/pull/1583)

## 0.166.0

### New Features ✨

#### Workspaces

- Store snapshot build facts in SQL by @sentry-junior in [#1580](https://github.com/getsentry/junior/pull/1580)
- Teach agent what Workspaces are by @sentry-junior in [#1581](https://github.com/getsentry/junior/pull/1581)

### Bug Fixes 🐛

#### Dashboard

- Show conversation archive action on mobile by @sentry-junior in [#1582](https://github.com/getsentry/junior/pull/1582)
- Keep mobile conversations at latest by @sentry-junior in [#1549](https://github.com/getsentry/junior/pull/1549)

#### Other

- (prompt) Treat ambient thread context as evidence only by @sentry-junior in [#1575](https://github.com/getsentry/junior/pull/1575)

## 0.165.0

### New Features ✨

- (workspaces) Improve Workspace settings and multi-repo AGENTS.md by @sentry-junior in [#1576](https://github.com/getsentry/junior/pull/1576)

### Bug Fixes 🐛

- (github) Classify review thread ownership denial as input error by @sentry-junior in [#1577](https://github.com/getsentry/junior/pull/1577)
- (tools) Classify repairable tool failures as input errors by @sentry-junior in [#1579](https://github.com/getsentry/junior/pull/1579)

## 0.164.0

### New Features ✨

#### Workspaces

- Hint associated Workspaces after clone by @sentry-junior in [#1572](https://github.com/getsentry/junior/pull/1572)
- Add admin API and dashboard UI by @sentry-junior in [#1562](https://github.com/getsentry/junior/pull/1562)

#### Other

- (github) Resolve feedback on Junior-authored PRs by @sentry-junior in [#1573](https://github.com/getsentry/junior/pull/1573)
- (linear) Add issue event tasks by @sentry-junior in [#1560](https://github.com/getsentry/junior/pull/1560)

### Bug Fixes 🐛

- (dashboard) Prefer unfinished grouped work by @sentry-junior in [#1568](https://github.com/getsentry/junior/pull/1568)
- (junior-github) Validate bot identity env vars in beforeToolExecute by @snowyukitty in [#1566](https://github.com/getsentry/junior/pull/1566)

### Internal Changes 🔧

#### Slack

- Keep failure coverage at owning boundaries by @dcramer in [#1574](https://github.com/getsentry/junior/pull/1574)
- Assert durable turn lifecycle outcomes by @dcramer in [#1565](https://github.com/getsentry/junior/pull/1565)

#### Other

- (local) Use real runtime boundaries by @dcramer in [#1569](https://github.com/getsentry/junior/pull/1569)
- (queue) Run durable scenarios through real agent by @dcramer in [#1571](https://github.com/getsentry/junior/pull/1571)

## 0.163.0

### New Features ✨

- (acp) Add remote ACP prototype by @gricha in [#1559](https://github.com/getsentry/junior/pull/1559)
- (dashboard) Set chat composer mobile input hints by @sentry-junior in [#1556](https://github.com/getsentry/junior/pull/1556)
- (workspaces) Add database-backed repository workspaces by @sentry-junior in [#1420](https://github.com/getsentry/junior/pull/1420)

### Internal Changes 🔧

#### Slack

- Exercise real paused turn wakes by @dcramer in [#1561](https://github.com/getsentry/junior/pull/1561)
- Run handler completions through real agent by @dcramer in [#1557](https://github.com/getsentry/junior/pull/1557)
- Run normal completions through real agent by @dcramer in [#1555](https://github.com/getsentry/junior/pull/1555)

#### Other

- Remove agent outcome exceptions by @dcramer in [#1558](https://github.com/getsentry/junior/pull/1558)

## 0.162.0

### New Features ✨

- (conversations) Search sessions by annotation by @sentry-junior in [#1530](https://github.com/getsentry/junior/pull/1530)
- (dashboard) Stack sidebar annotations by @sentry-junior in [#1552](https://github.com/getsentry/junior/pull/1552)

### Bug Fixes 🐛

#### Dashboard

- Remove queued messages individually by @sentry-junior in [#1554](https://github.com/getsentry/junior/pull/1554)
- Keep mobile composer fully visible by @sentry-junior in [#1550](https://github.com/getsentry/junior/pull/1550)
- Use git-pull-request icon for open PRs by @sentry-junior in [#1551](https://github.com/getsentry/junior/pull/1551)

### Internal Changes 🔧

#### Slack

- Run steering through real agent by @dcramer in [#1553](https://github.com/getsentry/junior/pull/1553)
- Run subscribed messages through real agent by @dcramer in [#1548](https://github.com/getsentry/junior/pull/1548)

#### Other

- (guardian) Publish score check on PR checklist by @sentry-junior in [#1542](https://github.com/getsentry/junior/pull/1542)

## 0.161.0

### New Features ✨

#### Dashboard

- Show unfinished work scopes in the conversation sidebar by @sentry-junior in [#1541](https://github.com/getsentry/junior/pull/1541)
- Post relevant visual screenshots on PRs by @sentry-junior in [#1526](https://github.com/getsentry/junior/pull/1526)

#### Other

- (artifacts) Publish public image URLs for GitHub embeds by @sentry-junior in [#1538](https://github.com/getsentry/junior/pull/1538)
- (profile) Add person-scoped plugin reports by @sentry-junior in [#1539](https://github.com/getsentry/junior/pull/1539)

### Bug Fixes 🐛

- (dashboard) Disable tooltips on mobile by @sentry-junior in [#1535](https://github.com/getsentry/junior/pull/1535)
- (github) Move link parsing into plugin by @sentry-junior in [#1523](https://github.com/getsentry/junior/pull/1523)
- (vercel) Accept opaque project IDs by @sentry-junior in [#1543](https://github.com/getsentry/junior/pull/1543)

### Internal Changes 🔧

#### Slack

- Run message content through real agent by @dcramer in [#1544](https://github.com/getsentry/junior/pull/1544)
- Run processing reactions through real agent by @dcramer in [#1540](https://github.com/getsentry/junior/pull/1540)
- Run assistant-thread contracts through real agent by @dcramer in [#1537](https://github.com/getsentry/junior/pull/1537)

#### Other

- (dashboard) Keep E2E assertions behavior-focused by @sentry-junior in [#1536](https://github.com/getsentry/junior/pull/1536)

## 0.160.0

### New Features ✨

- (attachments) Emit and render delivered attachment transcript items by @sentry-junior in [#1506](https://github.com/getsentry/junior/pull/1506)
- (dashboard) Show Junior version in mobile nav by @sentry-junior in [#1520](https://github.com/getsentry/junior/pull/1520)
- (octolens) Add MCP plugin by @sentry-junior in [#1531](https://github.com/getsentry/junior/pull/1531)

### Bug Fixes 🐛

- (agent) Surface review limits as tool rejections by @sentry-junior in [#1529](https://github.com/getsentry/junior/pull/1529)
- (dashboard) Stabilize live transcript viewport by @sentry-junior in [#1513](https://github.com/getsentry/junior/pull/1513)
- (github) Close issue resource annotations on webhook by @sentry-junior in [#1534](https://github.com/getsentry/junior/pull/1534)

### Documentation 📚

- (architecture) Define plugin domain ownership by @sentry-junior in [#1522](https://github.com/getsentry/junior/pull/1522)

### Internal Changes 🔧

#### Slack

- Run new mention paths through real agent by @dcramer in [#1528](https://github.com/getsentry/junior/pull/1528)
- Run edited replies through real agent by @dcramer in [#1527](https://github.com/getsentry/junior/pull/1527)
- Run image hydration through real agent by @dcramer in [#1524](https://github.com/getsentry/junior/pull/1524)
- Run attachment ingress through real agent by @dcramer in [#1515](https://github.com/getsentry/junior/pull/1515)

### Other

- lint(tests): Ban static system prompt assertions by @sentry-junior in [#1521](https://github.com/getsentry/junior/pull/1521)

## 0.159.0

### New Features ✨

#### Dashboard

- Cancel queued mailbox messages by @sentry-junior in [#1498](https://github.com/getsentry/junior/pull/1498)
- Mark private sidebar conversations by @sentry-junior in [#1512](https://github.com/getsentry/junior/pull/1512)

### Bug Fixes 🐛

#### Dashboard

- Keep mobile composer responsive during live activity by @sentry-junior in [#1519](https://github.com/getsentry/junior/pull/1519)
- Keep mobile composer ready after send by @sentry-junior in [#1517](https://github.com/getsentry/junior/pull/1517)

#### Other

- (chat) Keep archive through system noise by @sentry-junior in [#1511](https://github.com/getsentry/junior/pull/1511)
- (slack) Linkify owner/repo#number PR mentions by @sentry-junior in [#1518](https://github.com/getsentry/junior/pull/1518)

### Internal Changes 🔧

- (local) Run OAuth resume through real agent by @dcramer in [#1510](https://github.com/getsentry/junior/pull/1510)
- (plugins) Add plugin egress policy helper by @sentry-junior in [#1508](https://github.com/getsentry/junior/pull/1508)
- (slack) Remove false thread continuity coverage by @dcramer in [#1514](https://github.com/getsentry/junior/pull/1514)

## 0.158.0

### Bug Fixes 🐛

- (dashboard) Prioritize user messages after work finishes by @sentry-junior in [#1509](https://github.com/getsentry/junior/pull/1509)

### Internal Changes 🔧

- (local) Run delivery rollback through real agent by @dcramer in [#1507](https://github.com/getsentry/junior/pull/1507)

## 0.157.0

### New Features ✨

- (attachments) Serve conversation attachment bytes by @sentry-junior in [#1496](https://github.com/getsentry/junior/pull/1496)

### Bug Fixes 🐛

#### Dashboard

- Simplify transcript hierarchy and header by @sentry-junior in [#1491](https://github.com/getsentry/junior/pull/1491)
- Prioritize updates after work finishes by @sentry-junior in [#1492](https://github.com/getsentry/junior/pull/1492)
- Finish sends before cache refresh by @sentry-junior in [#1493](https://github.com/getsentry/junior/pull/1493)

#### Github

- Deny pull request approvals at egress by @sentry-junior in [#1500](https://github.com/getsentry/junior/pull/1500)
- Route PR metadata updates through the owned tool by @sentry-junior in [#1501](https://github.com/getsentry/junior/pull/1501)

### Documentation 📚

- (vercel) Document Blob attachment storage by @sentry-junior in [#1494](https://github.com/getsentry/junior/pull/1494)

### Internal Changes 🔧

#### Local

- Run tool events through real agent by @dcramer in [#1505](https://github.com/getsentry/junior/pull/1505)
- Exercise completion paths through real agent by @dcramer in [#1502](https://github.com/getsentry/junior/pull/1502)
- Remove scripted agent runner by @dcramer in [#1499](https://github.com/getsentry/junior/pull/1499)
- Exercise normal turns through real agent by @dcramer in [#1495](https://github.com/getsentry/junior/pull/1495)

#### Other

- (api) Run turn workers through real agent by @dcramer in [#1490](https://github.com/getsentry/junior/pull/1490)
- (slack) Run finalized replies through real agent by @dcramer in [#1497](https://github.com/getsentry/junior/pull/1497)

## 0.156.0

### New Features ✨

#### Dashboard

- Tighten conversation visual hierarchy by @sentry-junior in [#1486](https://github.com/getsentry/junior/pull/1486)
- Use a full-screen mobile navigation sheet by @sentry-junior in [#1482](https://github.com/getsentry/junior/pull/1482)

#### Other

- (attachments) Add conversation attachment storage by @sentry-junior in [#1465](https://github.com/getsentry/junior/pull/1465)

### Bug Fixes 🐛

#### Dashboard

- Rank priority by assigned work and recency by @sentry-junior in [#1489](https://github.com/getsentry/junior/pull/1489)
- Require known Slack message source by @sentry-junior in [#1488](https://github.com/getsentry/junior/pull/1488)
- Keep mobile composer above keyboard by @sentry-junior in [#1483](https://github.com/getsentry/junior/pull/1483)
- Expire archive undo notices by @sentry-junior in [#1481](https://github.com/getsentry/junior/pull/1481)

#### Other

- (memory) Admit recall by prompt budget instead of fixed N by @sentry-junior in [#1477](https://github.com/getsentry/junior/pull/1477)
- (slack) Ignore bot mentions inside code blocks by @sentry-junior in [#1484](https://github.com/getsentry/junior/pull/1484)

### Internal Changes 🔧

- (dashboard) Add common notice component by @sentry-junior in [#1485](https://github.com/getsentry/junior/pull/1485)
- (oauth) Exercise callback resumes through real agent by @dcramer in [#1487](https://github.com/getsentry/junior/pull/1487)
- Run MCP OAuth callback through real agent by @dcramer in [#1479](https://github.com/getsentry/junior/pull/1479)

## 0.155.0

### New Features ✨

#### Dashboard

- Show Slack source icon in transcripts by @sentry-junior in [#1476](https://github.com/getsentry/junior/pull/1476)
- Prioritize recent unfinished work by @sentry-junior in [#1439](https://github.com/getsentry/junior/pull/1439)
- Add installable shell manifest and icons by @sentry-junior in [#1462](https://github.com/getsentry/junior/pull/1462)
- Show connection loss and protect drafts by @sentry-junior in [#1457](https://github.com/getsentry/junior/pull/1457)

#### Other

- (notion) Expose limited write tools by @sentry-junior in [#1480](https://github.com/getsentry/junior/pull/1480)
- (sentry) Instrument Nitro app scaffolds by @dcramer in [#1463](https://github.com/getsentry/junior/pull/1463)

### Bug Fixes 🐛

#### Dashboard

- Respect mobile safe-area insets by @sentry-junior in [#1474](https://github.com/getsentry/junior/pull/1474)
- Pin secondary navigation to shell chrome by @sentry-junior in [#1469](https://github.com/getsentry/junior/pull/1469)
- Materialize conversation participants for feed membership by @sentry-junior in [#1449](https://github.com/getsentry/junior/pull/1449)

#### Other

- (chat) Serialize conversation writes by @dcramer in [#1471](https://github.com/getsentry/junior/pull/1471)
- (github) Resolve requester names via identity storage by @sentry-junior in [#1470](https://github.com/getsentry/junior/pull/1470)

### Documentation 📚

- (pi) Refresh agent integration skill by @dcramer in [#1467](https://github.com/getsentry/junior/pull/1467)

### Internal Changes 🔧

#### Dashboard

- Cap e2e job at 15 minutes by @sentry-junior in [#1464](https://github.com/getsentry/junior/pull/1464)
- Keep E2E focused on behavior by @sentry-junior in [#1458](https://github.com/getsentry/junior/pull/1458)

#### Other

- (deps) Bump pi packages to 0.84.1 by @sentry-junior in [#1473](https://github.com/getsentry/junior/pull/1473)
- Run MCP tools through real agent loop by @dcramer in [#1475](https://github.com/getsentry/junior/pull/1475)
- Harden agent integration boundaries by @dcramer in [#1472](https://github.com/getsentry/junior/pull/1472)
- Run OAuth Slack resume through real agent by @dcramer in [#1466](https://github.com/getsentry/junior/pull/1466)
- Remove simulated Slack file resume coverage by @dcramer in [#1459](https://github.com/getsentry/junior/pull/1459)
- Run Slack continuation through real agent by @dcramer in [#1452](https://github.com/getsentry/junior/pull/1452)

## 0.154.0

### New Features ✨

#### Dashboard

- Persist conversation drafts by @sentry-junior in [#1451](https://github.com/getsentry/junior/pull/1451)
- Simplify the mobile header by @sentry-junior in [#1446](https://github.com/getsentry/junior/pull/1446)

### Bug Fixes 🐛

#### Dashboard

- Prevent mobile focus zoom via viewport by @sentry-junior in [#1453](https://github.com/getsentry/junior/pull/1453)
- Keep emphasis markers out of bare transcript URLs by @sentry-junior in [#1447](https://github.com/getsentry/junior/pull/1447)
- Keep mobile composer focused during updates by @sentry-junior in [#1454](https://github.com/getsentry/junior/pull/1454)
- Keep mobile workspace in visual viewport by @sentry-junior in [#1448](https://github.com/getsentry/junior/pull/1448)

### Internal Changes 🔧

- Run dispatch recovery through real agent by @dcramer in [#1450](https://github.com/getsentry/junior/pull/1450)

## 0.153.0

### Bug Fixes 🐛

- (api) Prefer viewer for personal conversation feed by @sentry-junior in [#1445](https://github.com/getsentry/junior/pull/1445)

## 0.152.0

### Bug Fixes 🐛

#### Dashboard

- Scroll conversations to the end by @sentry-junior in [#1424](https://github.com/getsentry/junior/pull/1424)
- Densify conversation chrome and improve type by @sentry-junior in [#1433](https://github.com/getsentry/junior/pull/1433)

#### Other

- (github) Sync pull request annotation state by @sentry-junior in [#1435](https://github.com/getsentry/junior/pull/1435)
- (otel) Use canonical HTTP resend count attribute by @sentry-junior in [#1442](https://github.com/getsentry/junior/pull/1442)
- (web) Enable interactive provider authorization by @sentry-junior in [#1440](https://github.com/getsentry/junior/pull/1440)

### Internal Changes 🔧

- (warden) Enable built-in code review by @sentry-junior in [#1437](https://github.com/getsentry/junior/pull/1437)
- Run child concurrency through real agents by @dcramer in [#1443](https://github.com/getsentry/junior/pull/1443)
- Run child agent resume through real loop by @dcramer in [#1441](https://github.com/getsentry/junior/pull/1441)
- Run child agent invocation through real loop by @dcramer in [#1438](https://github.com/getsentry/junior/pull/1438)
- Run agent dispatch through real loop by @dcramer in [#1436](https://github.com/getsentry/junior/pull/1436)
- Enforce integration test boundaries by @dcramer in [#1434](https://github.com/getsentry/junior/pull/1434)

## 0.151.0

### New Features ✨

- (dashboard) Make mobile chat a read-reply surface by @sentry-junior in [#1413](https://github.com/getsentry/junior/pull/1413)

### Bug Fixes 🐛

#### Dashboard

- Default to new conversation by @sentry-junior in [#1432](https://github.com/getsentry/junior/pull/1432)
- Remove reply destination note by @sentry-junior in [#1431](https://github.com/getsentry/junior/pull/1431)
- Key gateway model usage by vendor id by @sentry-junior in [#1426](https://github.com/getsentry/junior/pull/1426)
- Collapse long pending message stacks by @sentry-junior in [#1429](https://github.com/getsentry/junior/pull/1429)
- Distinguish transcript context messages by @sentry-junior in [#1418](https://github.com/getsentry/junior/pull/1418)
- Stabilize transcript activity expansion by @sentry-junior in [#1416](https://github.com/getsentry/junior/pull/1416)

#### Other

- (api) Resolve Slack mailbox identities by @sentry-junior in [#1430](https://github.com/getsentry/junior/pull/1430)
- (auth) Restore MCP connections per turn actor only by @sentry-junior in [#1414](https://github.com/getsentry/junior/pull/1414)
- (task-execution) Re-park slow timeouts on a fresh wake by @sentry-junior in [#1415](https://github.com/getsentry/junior/pull/1415)

### Internal Changes 🔧

- (agent) Add fixed model output fixture by @dcramer in [#1427](https://github.com/getsentry/junior/pull/1427)
- (slack) Use typed Chat SDK fixtures by @dcramer in [#1428](https://github.com/getsentry/junior/pull/1428)

## 0.150.1

- No documented changes.

## 0.150.0

### New Features ✨

#### Dashboard

- Make transcript conversation-first by @sentry-junior in [#1412](https://github.com/getsentry/junior/pull/1412)
- Add user profile settings by @sentry-junior in [#1411](https://github.com/getsentry/junior/pull/1411)

### Bug Fixes 🐛

- (dashboard) Remove conversation visibility helper text by @sentry-junior in [#1410](https://github.com/getsentry/junior/pull/1410)

### Internal Changes 🔧

- (agent) Flatten AgentRun public launch contract by @sentry-junior in [#1405](https://github.com/getsentry/junior/pull/1405)

## 0.149.0

### New Features ✨

#### Conversations

- Show pending mailbox messages in transcript by @sentry-junior in [#1407](https://github.com/getsentry/junior/pull/1407)
- Generate titles outside Slack by @sentry-junior in [#1404](https://github.com/getsentry/junior/pull/1404)
- Create private dashboard roots by @sentry-junior in [#1406](https://github.com/getsentry/junior/pull/1406)
- Add dashboard composer by @sentry-junior in [#1399](https://github.com/getsentry/junior/pull/1399)

#### Dashboard

- Expose token cache hit rate by @sentry-junior in [#1408](https://github.com/getsentry/junior/pull/1408)
- Use icon for new conversation by @sentry-junior in [#1409](https://github.com/getsentry/junior/pull/1409)

## 0.148.0

### New Features ✨

#### Conversations

- Continue Slack roots from the dashboard by @sentry-junior in [#1384](https://github.com/getsentry/junior/pull/1384)
- Run private API turns on the shared worker by @sentry-junior in [#1371](https://github.com/getsentry/junior/pull/1371)

#### Dashboard

- Improve tasks overview by @sentry-junior in [#1380](https://github.com/getsentry/junior/pull/1380)
- Show conversation privacy notice by @sentry-junior in [#1372](https://github.com/getsentry/junior/pull/1372)

#### Other

- (slack) Expand public context reads for teammate UX by @sentry-junior in [#1388](https://github.com/getsentry/junior/pull/1388)

### Bug Fixes 🐛

#### Chat

- Finish turn after Slack accepts the reply by @sentry-junior in [#1397](https://github.com/getsentry/junior/pull/1397)
- Yield paused work after request deadline by @sentry-junior in [#1381](https://github.com/getsentry/junior/pull/1381)

#### Dashboard

- Unify chart legend styling by @dcramer in [#1390](https://github.com/getsentry/junior/pull/1390)
- Restore the local viewer by @sentry-junior in [#1383](https://github.com/getsentry/junior/pull/1383)

#### Slack

- Safer name search and creator attribution by @sentry-junior in [#1396](https://github.com/getsentry/junior/pull/1396)
- Resolve passive transcript actors by @dcramer in [#1379](https://github.com/getsentry/junior/pull/1379)

#### Other

- (agent-browser) Preinstall Playwright Chromium and stop false browser outages by @sentry-junior in [#1387](https://github.com/getsentry/junior/pull/1387)

### Internal Changes 🔧

#### Api

- Default personalized API responses to no-store by @sentry-junior in [#1395](https://github.com/getsentry/junior/pull/1395)
- Convert top-level routes to native Hono by @sentry-junior in [#1392](https://github.com/getsentry/junior/pull/1392)
- Convert conversation routes to native Hono by @sentry-junior in [#1391](https://github.com/getsentry/junior/pull/1391)
- Convert people routes to native Hono by @sentry-junior in [#1389](https://github.com/getsentry/junior/pull/1389)
- Convert locations to native Hono routes by @sentry-junior in [#1386](https://github.com/getsentry/junior/pull/1386)
- Convert personal tokens to native Hono routes by @sentry-junior in [#1382](https://github.com/getsentry/junior/pull/1382)
- Use Hono validation for native routes by @sentry-junior in [#1378](https://github.com/getsentry/junior/pull/1378)
- Pass viewer through reporting access by @sentry-junior in [#1376](https://github.com/getsentry/junior/pull/1376)
- Put canonical User on request context by @sentry-junior in [#1374](https://github.com/getsentry/junior/pull/1374)

#### Other

- (conversations) Use publishExternally for external replies by @dcramer in [#1238](https://github.com/getsentry/junior/pull/1238)

## 0.147.0

### New Features ✨

- (github) Add trusted data to check events by @sentry-junior in [#1363](https://github.com/getsentry/junior/pull/1363)
- (telemetry) Track auxiliary model costs by @sentry-junior in [#1366](https://github.com/getsentry/junior/pull/1366)
- (tools) Add provider-scoped userLookup by @sentry-junior in [#1359](https://github.com/getsentry/junior/pull/1359)

### Bug Fixes 🐛

- (agent) Stop turn timeouts looking like cancelled failures by @sentry-junior in [#1331](https://github.com/getsentry/junior/pull/1331)
- (slack) Add team read scope by @dcramer in [#1360](https://github.com/getsentry/junior/pull/1360)

### Documentation 📚

- Enforce technical simplified English by @sentry-junior in [#1364](https://github.com/getsentry/junior/pull/1364)

### Internal Changes 🔧

#### Chat

- Separate vision cache from thread scratch by @sentry-junior in [#1368](https://github.com/getsentry/junior/pull/1368)
- Remove thread artifact state by @sentry-junior in [#1367](https://github.com/getsentry/junior/pull/1367)
- Persist location configuration in SQL by @sentry-junior in [#1357](https://github.com/getsentry/junior/pull/1357)

## 0.146.0

### New Features ✨

- (conversations) Expand and align retained conversation tools by @sentry-junior in [#1355](https://github.com/getsentry/junior/pull/1355)
- (slack) Resolve identity-backed mentions by @sentry-junior in [#1358](https://github.com/getsentry/junior/pull/1358)

### Bug Fixes 🐛

#### Slack

- Render blocks in secondary attachments by @erickreutz in [#1346](https://github.com/getsentry/junior/pull/1346)
- Return mention format from user lookup by @sentry-junior in [#1352](https://github.com/getsentry/junior/pull/1352)

#### Other

- (tools) Rank catalog searches by relevance by @dcramer in [#1351](https://github.com/getsentry/junior/pull/1351)

### Documentation 📚

#### Policy

- Add agent-steering anti prompt-bloat rules by @sentry-junior in [#1354](https://github.com/getsentry/junior/pull/1354)
- Tighten frontend component taste rules by @sentry-junior in [#1353](https://github.com/getsentry/junior/pull/1353)

#### Other

- (policies) Rewrite policies in plain English by @sentry-junior in [#1350](https://github.com/getsentry/junior/pull/1350)

### Internal Changes 🔧

- (chat) Drop dead turn-cursor model metadata by @sentry-junior in [#1356](https://github.com/getsentry/junior/pull/1356)

## 0.145.0

### New Features ✨

- (dashboard) Compact task conversation header by @sentry-junior in [#1347](https://github.com/getsentry/junior/pull/1347)

### Documentation 📚

- (github) Improve PR description guidance by @sentry-junior in [#1345](https://github.com/getsentry/junior/pull/1345)

### Internal Changes 🔧

- (chat) Simplify durable conversation execution by @sentry-junior in [#1344](https://github.com/getsentry/junior/pull/1344)
- (evals) Run suites only on eval changes or labels by @sentry-junior in [#1348](https://github.com/getsentry/junior/pull/1348)

## 0.144.0

### New Features ✨

#### Dashboard

- Add task navigation with shared filters by @sentry-junior in [#1339](https://github.com/getsentry/junior/pull/1339)
- Add opt-in average line to activity charts by @sentry-junior in [#1338](https://github.com/getsentry/junior/pull/1338)
- Link task-triggered conversations back to their task by @sentry-junior in [#1306](https://github.com/getsentry/junior/pull/1306)
- Show daily profile usage in activity tooltips by @sentry-junior in [#1340](https://github.com/getsentry/junior/pull/1340)

#### Other

- (scheduler) Move scheduled tasks via list and update by @sentry-junior in [#1336](https://github.com/getsentry/junior/pull/1336)

### Bug Fixes 🐛

- (github) Treat sandbox clone as ordinary read work by @sentry-junior in [#1333](https://github.com/getsentry/junior/pull/1333)
- (scheduler) Point management errors at current destination by @sentry-junior in [#1341](https://github.com/getsentry/junior/pull/1341)

### Internal Changes 🔧

- (dashboard) Share secondary navigation by @sentry-junior in [#1337](https://github.com/getsentry/junior/pull/1337)
- (deps) Bump react-router from 7.16.0 to 7.18.2 by @dependabot in [#1295](https://github.com/getsentry/junior/pull/1295)

## 0.143.0

### Bug Fixes 🐛

#### Dashboard

- Share chart header and axis label components by @sentry-junior in [#1329](https://github.com/getsentry/junior/pull/1329)
- Share page-level time range selectors by @sentry-junior in [#1330](https://github.com/getsentry/junior/pull/1330)

### Internal Changes 🔧

#### Dashboard

- Extract shared drawer components by @sentry-junior in [#1334](https://github.com/getsentry/junior/pull/1334)
- Enable oxlint React hooks rules by @sentry-junior in [#1332](https://github.com/getsentry/junior/pull/1332)

#### Other

- (evals) Prefer natural user-led prompts by @sentry-junior in [#1327](https://github.com/getsentry/junior/pull/1327)

## 0.142.0

### New Features ✨

- (tasks) Generate and display short task titles by @sentry-junior in [#1318](https://github.com/getsentry/junior/pull/1318)

### Bug Fixes 🐛

- (dashboard) Render Guardian review bars by @sentry-junior in [#1325](https://github.com/getsentry/junior/pull/1325)
- (scheduler) Require action review for delete and run-now by @sentry-junior in [#1324](https://github.com/getsentry/junior/pull/1324)
- (slack) Route silent acknowledgements through reactions by @sentry-junior in [#1322](https://github.com/getsentry/junior/pull/1322)

### Internal Changes 🔧

- (chat) Remove unused conversation working stats by @sentry-junior in [#1323](https://github.com/getsentry/junior/pull/1323)
- (evals) Align scheduled post intent with Guardian by @sentry-junior in [#1326](https://github.com/getsentry/junior/pull/1326)

## 0.141.0

### New Features ✨

- (chat) Surface AGENTS.md in conversation transcripts by @sentry-junior in [#1321](https://github.com/getsentry/junior/pull/1321)

### Bug Fixes 🐛

- (dashboard) Add shared tooltips to memory charts by @sentry-junior in [#1317](https://github.com/getsentry/junior/pull/1317)

### Internal Changes 🔧

#### Chat

- Write thread/channel scratch with Junior TTL by @sentry-junior in [#1320](https://github.com/getsentry/junior/pull/1320)
- Remove turn-session ops metadata from Redis by @sentry-junior in [#1315](https://github.com/getsentry/junior/pull/1315)

#### Other

- (evals) Split suites into independent workflows by @sentry-junior in [#1319](https://github.com/getsentry/junior/pull/1319)

## 0.140.0

### New Features ✨

- (scheduler) Include dashboard task links in schedule tool results by @sentry-junior in [#1305](https://github.com/getsentry/junior/pull/1305)

### Bug Fixes 🐛

#### Scheduler

- Keep completed one-off tasks visible to creators by @sentry-junior in [#1304](https://github.com/getsentry/junior/pull/1304)
- Emit scheduled-task lifecycle telemetry by @sentry-junior in [#1303](https://github.com/getsentry/junior/pull/1303)

### Internal Changes 🔧

#### Chat

- Thin turn-session recovery indexes by @sentry-junior in [#1313](https://github.com/getsentry/junior/pull/1313)
- Shorten turn session retention by @sentry-junior in [#1308](https://github.com/getsentry/junior/pull/1308)

#### Evals

- Remove direct memory adjudication case by @sentry-junior in [#1314](https://github.com/getsentry/junior/pull/1314)
- Move wave-2 event-task and scheduler contracts by @sentry-junior in [#1312](https://github.com/getsentry/junior/pull/1312)
- Bump vitest-evals and use Check Run score by @sentry-junior in [#1307](https://github.com/getsentry/junior/pull/1307)
- Trigger suites independently by @sentry-junior in [#1311](https://github.com/getsentry/junior/pull/1311)
- Move wave-1 system contracts into integration by @sentry-junior in [#1309](https://github.com/getsentry/junior/pull/1309)
- Use native pass-rate gating under Evals jobs by @sentry-junior in [#1294](https://github.com/getsentry/junior/pull/1294)

## 0.139.0

### New Features ✨

- (tasks) Browse terminal task executions from the dashboard by @sentry-junior in [#1299](https://github.com/getsentry/junior/pull/1299)
- (telemetry) Include Junior version in deployment release by @sentry-junior in [#1302](https://github.com/getsentry/junior/pull/1302)

### Bug Fixes 🐛

#### Dashboard

- Add compact badge and chart type step by @sentry-junior in [#1296](https://github.com/getsentry/junior/pull/1296)
- Label the active model in metric tooltips by @sentry-junior in [#1297](https://github.com/getsentry/junior/pull/1297)

#### Other

- (transcript) Preserve readable markdown structure by @sentry-junior in [#1300](https://github.com/getsentry/junior/pull/1300)

### Internal Changes 🔧

#### Evals

- Split integration and behavioral suites by @sentry-junior in [#1301](https://github.com/getsentry/junior/pull/1301)
- Add isolated Guardian decision suite by @sentry-junior in [#1293](https://github.com/getsentry/junior/pull/1293)

#### Other

- (chat) Stop writing actor into turn-session Redis by @sentry-junior in [#1298](https://github.com/getsentry/junior/pull/1298)

## 0.138.0

### New Features ✨

- (agent) Add durable agent invocations and spawning by @dcramer in [#1065](https://github.com/getsentry/junior/pull/1065)

### Bug Fixes 🐛

- (chat) Bound conversation work retries by @sentry-junior in [#1287](https://github.com/getsentry/junior/pull/1287)
- (dashboard) Simplify task table layout by @sentry-junior in [#1291](https://github.com/getsentry/junior/pull/1291)
- (evals) Build real Chat SDK messages in the harness by @sentry-junior in [#1292](https://github.com/getsentry/junior/pull/1292)

### Internal Changes 🔧

- (chat) Project turn sessions through explicit schemas by @sentry-junior in [#1286](https://github.com/getsentry/junior/pull/1286)
- (dashboard) Remove flavor headers by @sentry-junior in [#1290](https://github.com/getsentry/junior/pull/1290)
- (evals) Gate the suite on aggregate pass rate by @sentry-junior in [#1289](https://github.com/getsentry/junior/pull/1289)

## 0.137.0

### New Features ✨

#### Dashboard

- Show conversation activity on system overview by @sentry-junior in [#1282](https://github.com/getsentry/junior/pull/1282)
- Make detail rows selectable by @sentry-junior in [#1271](https://github.com/getsentry/junior/pull/1271)

#### Other

- (github) Allow workflow run control by @sentry-junior in [#1269](https://github.com/getsentry/junior/pull/1269)
- (slack) Build thread archive source urls from team.info by @sentry-junior in [#1283](https://github.com/getsentry/junior/pull/1283)

### Bug Fixes 🐛

#### Dashboard

- Enforce a readable type scale floor by @sentry-junior in [#1284](https://github.com/getsentry/junior/pull/1284)
- Show live conversation metrics by @sentry-junior in [#1280](https://github.com/getsentry/junior/pull/1280)

#### Slack

- Trust canonical formatted message text by @sentry-junior in [#1270](https://github.com/getsentry/junior/pull/1270)
- Align passive reply router with Guardian by @sentry-junior in [#1281](https://github.com/getsentry/junior/pull/1281)

#### Other

- (ai-gateway) Prefer Vercel OIDC for project attribution by @sentry-junior in [#1275](https://github.com/getsentry/junior/pull/1275)
- (ci) Unblock mainline typecheck, lint, and integration failures by @sentry-junior in [#1285](https://github.com/getsentry/junior/pull/1285)
- (config) Warn on unregistered config defaults by @dcramer in [#1265](https://github.com/getsentry/junior/pull/1265)
- (sandbox) Start dockerd for nested Docker Compose by @sentry-junior in [#1274](https://github.com/getsentry/junior/pull/1274)

### Documentation 📚

- (concepts) Rewrite product model docs by @sentry-junior in [#1277](https://github.com/getsentry/junior/pull/1277)
- (plugins) Standardize config reference sections by @sentry-junior in [#1278](https://github.com/getsentry/junior/pull/1278)
- (reference) Keep plugin env off config page by @sentry-junior in [#1276](https://github.com/getsentry/junior/pull/1276)
- (sentry) Use plugin constructor in setup guidance by @sentry-junior in [#1273](https://github.com/getsentry/junior/pull/1273)

### Internal Changes 🔧

- (chat) Load turn-session routing from SQL on resume by @sentry-junior in [#1268](https://github.com/getsentry/junior/pull/1268)

### Other

- .github/workflows: Migrate workflows to Blacksmith runners by @blacksmith-sh in [#1272](https://github.com/getsentry/junior/pull/1272)

## 0.136.1

### Bug Fixes 🐛

- (memory) Accept canonical system actors by @dcramer in [#1264](https://github.com/getsentry/junior/pull/1264)

## 0.136.0

### New Features ✨

- (dashboard) Add shareable task and memory views by @sentry-junior in [#1262](https://github.com/getsentry/junior/pull/1262)
- (github) Expose pull_request.opened and ready_for_review events by @sentry-junior in [#1259](https://github.com/getsentry/junior/pull/1259)
- (sentry) Add issue resource events by @sentry-junior in [#1260](https://github.com/getsentry/junior/pull/1260)
- (vercel) Add project-scoped deployment subscriptions by @sentry-junior in [#1263](https://github.com/getsentry/junior/pull/1263)

### Documentation 📚

- (plugins) Document resource subscriptions by @sentry-junior in [#1261](https://github.com/getsentry/junior/pull/1261)

## 0.135.0

### Bug Fixes 🐛

#### Dashboard

- Open memory details in a slide-out drawer by @sentry-junior in [#1256](https://github.com/getsentry/junior/pull/1256)
- Polish tasks page and open details in a slide-out by @sentry-junior in [#1254](https://github.com/getsentry/junior/pull/1254)

#### Other

- (memory) Keep personal prefs in automatic recall by @sentry-junior in [#1255](https://github.com/getsentry/junior/pull/1255)
- (tasks) Remove plugin background work from tasks by @sentry-junior in [#1253](https://github.com/getsentry/junior/pull/1253)

## 0.134.0

### New Features ✨

- (chat) Load repository AGENTS.md context by @dcramer in [#1229](https://github.com/getsentry/junior/pull/1229)
- (dashboard) Show per-task execution analytics by @sentry-junior in [#1220](https://github.com/getsentry/junior/pull/1220)
- (memory) Add recall and extraction flags by @sentry-junior in [#1245](https://github.com/getsentry/junior/pull/1245)

### Bug Fixes 🐛

- (github) Post PR reviews and inline comments as the App bot by @sentry-junior in [#1252](https://github.com/getsentry/junior/pull/1252)
- (slack) Make user lookup reliable across models by @Elih96 in [#1251](https://github.com/getsentry/junior/pull/1251)

### Internal Changes 🔧

- (memory) Harden hybrid automatic recall by @sentry-junior in [#1250](https://github.com/getsentry/junior/pull/1250)

## 0.133.0

### New Features ✨

- (dashboard) Make result lists easier to scan by @dcramer in [#1240](https://github.com/getsentry/junior/pull/1240)
- (sql) Configure statement timeout by @dcramer in [#1236](https://github.com/getsentry/junior/pull/1236)

### Bug Fixes 🐛

#### Slack

- Bind dispatched conversations to threads by @sentry-junior in [#1232](https://github.com/getsentry/junior/pull/1232)
- Recognize interrupts after mentions by @sentry-junior in [#1239](https://github.com/getsentry/junior/pull/1239)

### Internal Changes 🔧

- (memory) Bound lexical ranking candidates by @dcramer in [#1242](https://github.com/getsentry/junior/pull/1242)
- (sql) Cap runtime statements at 30 seconds by @dcramer in [#1235](https://github.com/getsentry/junior/pull/1235)

## 0.132.0

### New Features ✨

- (dashboard) Simplify system navigation by @dcramer in [#1231](https://github.com/getsentry/junior/pull/1231)
- (sentry) Expand OAuth scopes by @sentry-junior in [#1230](https://github.com/getsentry/junior/pull/1230)

### Bug Fixes 🐛

- (scheduler) Drop paused scheduled-task status by @sentry-junior in [#1226](https://github.com/getsentry/junior/pull/1226)

### Internal Changes 🔧

- (conversations) Introduce provider location read model by @dcramer in [#1205](https://github.com/getsentry/junior/pull/1205)
- (memory) Optimize lexical search by @dcramer in [#1233](https://github.com/getsentry/junior/pull/1233)

## 0.131.0

### New Features ✨

- (sandbox) Add Docker Compose to baseline by @sentry-junior in [#1225](https://github.com/getsentry/junior/pull/1225)

### Bug Fixes 🐛

- (event-tasks) Add reply attribution footer for event dispatches by @sentry-junior in [#1223](https://github.com/getsentry/junior/pull/1223)
- (slack) Disable message unfurls by @sentry-junior in [#1222](https://github.com/getsentry/junior/pull/1222)

### Internal Changes 🔧

- (memory) Remove structured identifier matching by @dcramer in [#1227](https://github.com/getsentry/junior/pull/1227)

## 0.130.0

### New Features ✨

- (github) Add release resource watches by @sentry-junior in [#1219](https://github.com/getsentry/junior/pull/1219)

### Bug Fixes 🐛

- (github) Deliver repository-scoped PR events by @sentry-junior in [#1216](https://github.com/getsentry/junior/pull/1216)

## 0.129.0

### Breaking Changes 🛠

- (core) Move Scheduler into core by @dcramer in [#1212](https://github.com/getsentry/junior/pull/1212)

### New Features ✨

- (dashboard) Group conversations by activity by @dcramer in [#1213](https://github.com/getsentry/junior/pull/1213)
- (sandbox) Configure vCPUs from app options by @sentry-junior in [#1215](https://github.com/getsentry/junior/pull/1215)

### Documentation 📚

- (homepage) Showcase integrations by @dcramer in [#1211](https://github.com/getsentry/junior/pull/1211)

## 0.128.0

### Breaking Changes 🛠

- (plugins) Use canonical users for personal ownership by @dcramer in [#1196](https://github.com/getsentry/junior/pull/1196)
- (tools) Use canonical tool outputs by @dcramer in [#1207](https://github.com/getsentry/junior/pull/1207)

### New Features ✨

- (core) Run tasks from resource events by @dcramer in [#1176](https://github.com/getsentry/junior/pull/1176)

### Bug Fixes 🐛

#### Dashboard

- Preserve expanded transcript events by @dcramer in [#1204](https://github.com/getsentry/junior/pull/1204)
- Distinguish memory events from reasoning by @dcramer in [#1202](https://github.com/getsentry/junior/pull/1202)

#### Other

- (agent) Keep MCP provider failures out of action review by @dcramer in [#1209](https://github.com/getsentry/junior/pull/1209)
- (core) Scope resource events to Slack workspace by @dcramer in [#1201](https://github.com/getsentry/junior/pull/1201)

### Documentation 📚

- Drop stale ABOUT.md and plugin migration notes by @sentry-junior in [#1198](https://github.com/getsentry/junior/pull/1198)

### Internal Changes 🔧

#### Dashboard

- Animate active indicators by @dcramer in [#1203](https://github.com/getsentry/junior/pull/1203)
- Increase small text size by @dcramer in [#1199](https://github.com/getsentry/junior/pull/1199)

#### Other

- (docs) Soften homepage color scheme by @dcramer in [#1208](https://github.com/getsentry/junior/pull/1208)

## 0.127.0

### New Features ✨

- (core) Catalog plugin resource events by @dcramer in [#1191](https://github.com/getsentry/junior/pull/1191)
- (dashboard) Add personal spend to profile menu by @dcramer in [#1195](https://github.com/getsentry/junior/pull/1195)

### Bug Fixes 🐛

- (dashboard) Support selectable tooltips across inputs by @dcramer in [#1189](https://github.com/getsentry/junior/pull/1189)
- (github) Bracket the secondary Sentry link by @sentry-junior in [#1193](https://github.com/getsentry/junior/pull/1193)
- (scheduler) Backfill legacy conversation access by @dcramer in [#1192](https://github.com/getsentry/junior/pull/1192)

### Internal Changes 🔧

- (dashboard) Group stats under System by @dcramer in [#1194](https://github.com/getsentry/junior/pull/1194)

## 0.126.1

### Bug Fixes 🐛

- (dashboard) Correct metric tooltip layout by @dcramer in [#1190](https://github.com/getsentry/junior/pull/1190)

## 0.126.0

### Breaking Changes 🛠

- (plugin-api) Standardize source visibility by @dcramer in [#1183](https://github.com/getsentry/junior/pull/1183)

### New Features ✨

- (dashboard) Improve cost breakdowns by @dcramer in [#1181](https://github.com/getsentry/junior/pull/1181)
- (scheduler) Label scheduled task replies by @dcramer in [#1187](https://github.com/getsentry/junior/pull/1187)

### Bug Fixes 🐛

- (dashboard) Reuse cached API reads by @dcramer in [#1180](https://github.com/getsentry/junior/pull/1180)
- (prompt) Keep skill routing in skill policy by @sentry-junior in [#1179](https://github.com/getsentry/junior/pull/1179)
- (scheduler) Preserve public dispatch visibility by @dcramer in [#1182](https://github.com/getsentry/junior/pull/1182)

## 0.125.0

### New Features ✨

#### Conversations

- Show auxiliary cost breakdown by @dcramer in [#1178](https://github.com/getsentry/junior/pull/1178)
- Persist structured session source by @sentry-junior in [#1172](https://github.com/getsentry/junior/pull/1172)

#### Memory

- Track automatic recall cost by @dcramer in [#1177](https://github.com/getsentry/junior/pull/1177)
- Chart passive extraction cost by @dcramer in [#1175](https://github.com/getsentry/junior/pull/1175)
- Track passive extraction cost by @dcramer in [#1173](https://github.com/getsentry/junior/pull/1173)

#### Other

- (dashboard) Add all plugins system view by @dcramer in [#1171](https://github.com/getsentry/junior/pull/1171)
- (scheduler) Default to creator credentials by @dcramer in [#1169](https://github.com/getsentry/junior/pull/1169)

## 0.124.2

### New Features ✨

- (memory) Surface public memories in dashboard by @sentry-junior in [#1168](https://github.com/getsentry/junior/pull/1168)

## 0.124.1

### New Features ✨

- (github) Show dashboard and Sentry session links by @sentry-junior in [#1165](https://github.com/getsentry/junior/pull/1165)
- Improve memory management across user pages and dashboard by @dcramer in [#1159](https://github.com/getsentry/junior/pull/1159)

### Bug Fixes 🐛

- (dashboard) Slim mobile conversation chrome by @sentry-junior in [#1166](https://github.com/getsentry/junior/pull/1166)

## 0.124.0

### New Features ✨

- (conversations) Add authentication structured events by @sentry-junior in [#1161](https://github.com/getsentry/junior/pull/1161)

### Bug Fixes 🐛

- (agent) Harden Guardian structured review by @dcramer in [#1164](https://github.com/getsentry/junior/pull/1164)

### Documentation 📚

- (skills) Keep ticket handoffs diagnosis-first by @sentry-junior in [#1152](https://github.com/getsentry/junior/pull/1152)

### Internal Changes 🔧

- (dashboard) Organize component ownership by @dcramer in [#1160](https://github.com/getsentry/junior/pull/1160)

## 0.123.0

### New Features ✨

#### Dashboard

- Add Guardian stats to System by @dcramer in [#1155](https://github.com/getsentry/junior/pull/1155)
- Animate archived conversations by @dcramer in [#1145](https://github.com/getsentry/junior/pull/1145)

#### Other

- (agent) Enforce Guardian action review by @dcramer in [#1082](https://github.com/getsentry/junior/pull/1082)
- (plugins) Add structured conversation events by @dcramer in [#1154](https://github.com/getsentry/junior/pull/1154)
- (slack) Force unsubscribe with !stop by @sentry-junior in [#1144](https://github.com/getsentry/junior/pull/1144)

### Bug Fixes 🐛

#### Dashboard

- Add conversations navigation link by @dcramer in [#1158](https://github.com/getsentry/junior/pull/1158)
- Remove conversation list from location details by @dcramer in [#1157](https://github.com/getsentry/junior/pull/1157)
- Attribute transcript messages to Slack actors by @dcramer in [#1151](https://github.com/getsentry/junior/pull/1151)
- Render user prose as markdown by @dcramer in [#1153](https://github.com/getsentry/junior/pull/1153)
- Show ellipsis for long conversation titles by @dcramer in [#1150](https://github.com/getsentry/junior/pull/1150)

#### Other

- (agent) Require tool behavior annotations by @dcramer in [#1156](https://github.com/getsentry/junior/pull/1156)
- (github) Drop redundant "via Junior" from requester attribution by @sentry-junior in [#1147](https://github.com/getsentry/junior/pull/1147)

### Internal Changes 🔧

#### Deps

- Bump astro from 6.3.7 to 7.1.1 by @dependabot in [#1063](https://github.com/getsentry/junior/pull/1063)
- Bump hono from 4.12.22 to 4.12.27 by @dependabot in [#1061](https://github.com/getsentry/junior/pull/1061)
- Bump better-auth from 1.6.11 to 1.6.22 by @dependabot in [#1048](https://github.com/getsentry/junior/pull/1048)

#### Other

- (deps-dev) Bump undici from 7.28.0 to 7.29.0 in /packages/junior-evals by @dependabot in [#1047](https://github.com/getsentry/junior/pull/1047)
- (tools) Make deferred tool schemas authoritative by @sentry-junior in [#1140](https://github.com/getsentry/junior/pull/1140)

### Other

- Remove broken GitHub asset skill by @dcramer in [#1143](https://github.com/getsentry/junior/pull/1143)

## 0.122.1

### Bug Fixes 🐛

- (linear) Annotate save_issue creates via afterMcpTool by @sentry-junior in [#1142](https://github.com/getsentry/junior/pull/1142)

## 0.122.0

### New Features ✨

- (scheduler) Add personal scheduled tasks page by @dcramer in [#1135](https://github.com/getsentry/junior/pull/1135)

### Bug Fixes 🐛

#### Chat

- Correct compaction and empty output continuation by @dcramer in [#1137](https://github.com/getsentry/junior/pull/1137)
- Order agent history before visible replies by @dcramer in [#1128](https://github.com/getsentry/junior/pull/1128)

#### Other

- (linear) Wrap save_issue mutations by @dcramer in [#1136](https://github.com/getsentry/junior/pull/1136)
- (slack) Continue after image analysis failures by @dcramer in [#1139](https://github.com/getsentry/junior/pull/1139)
- (tools) Bound conversation event query responses by @dcramer in [#1134](https://github.com/getsentry/junior/pull/1134)

### Internal Changes 🔧

- (logging) Simplify structured event emission by @dcramer in [#1138](https://github.com/getsentry/junior/pull/1138)
- Enforce higher-fidelity test boundaries by @dcramer in [#1132](https://github.com/getsentry/junior/pull/1132)

## 0.121.0

### New Features ✨

- (github) Watch deployments by commit by @dcramer in [#1129](https://github.com/getsentry/junior/pull/1129)
- (memory) Add system diagnostics by @dcramer in [#1131](https://github.com/getsentry/junior/pull/1131)

### Bug Fixes 🐛

- (evals) Stabilize agent behavior suites by @dcramer in [#1112](https://github.com/getsentry/junior/pull/1112)
- (memory) Persist personal recall context by @dcramer in [#1130](https://github.com/getsentry/junior/pull/1130)

## 0.120.0

### New Features ✨

- (linear) Add native issue creation tool by @dcramer in [#1119](https://github.com/getsentry/junior/pull/1119)
- (memory) Add personal memory REST management by @dcramer in [#1126](https://github.com/getsentry/junior/pull/1126)

### Bug Fixes 🐛

- (memory) Improve recall relevance by @dcramer in [#1127](https://github.com/getsentry/junior/pull/1127)

### Internal Changes 🔧

- (dashboard) Compact annotation links by @dcramer in [#1125](https://github.com/getsentry/junior/pull/1125)

## 0.119.0

### Breaking Changes 🛠

- (plugins) Standardize plugin factory names by @dcramer in [#1122](https://github.com/getsentry/junior/pull/1122)

### New Features ✨

- (reporting) Expose assistant reasoning events by @dcramer in [#1104](https://github.com/getsentry/junior/pull/1104)
- (telemetry) Add GenAI message size attributes by @sentry-junior in [#1123](https://github.com/getsentry/junior/pull/1123)

### Bug Fixes 🐛

- (compaction) Require evidence before marking tasks complete by @sentry-junior in [#1121](https://github.com/getsentry/junior/pull/1121)
- (prompt) Keep Slack replies brief by @sentry-junior in [#1124](https://github.com/getsentry/junior/pull/1124)
- (slack) Normalize Canvas markdown by @dcramer in [#1115](https://github.com/getsentry/junior/pull/1115)

## 0.118.0

### New Features ✨

#### Github

- Link issues to conversations by @dcramer in [#1102](https://github.com/getsentry/junior/pull/1102)
- Subscribe to deployment events by @dcramer in [#1094](https://github.com/getsentry/junior/pull/1094)

#### Other

- (docs) Redesign Junior homepage by @dcramer in [#1106](https://github.com/getsentry/junior/pull/1106)
- (plugins) Add core-rendered user pages by @dcramer in [#1113](https://github.com/getsentry/junior/pull/1113)
- (reporting) Record daily skill usage by @dcramer in [#1101](https://github.com/getsentry/junior/pull/1101)

### Bug Fixes 🐛

#### Dashboard

- Forward token and stats routes by @dcramer in [#1116](https://github.com/getsentry/junior/pull/1116)
- Tidy system plugin reporting views by @dcramer in [#1100](https://github.com/getsentry/junior/pull/1100)
- Stringify tool argument strings by @dcramer in [#1105](https://github.com/getsentry/junior/pull/1105)

#### Other

- (skills) Load dollar-prefixed skill references by @dcramer in [#1099](https://github.com/getsentry/junior/pull/1099)

### Documentation 📚

- Use Junior mascot across homepage branding by @dcramer in [#1111](https://github.com/getsentry/junior/pull/1111)

### Internal Changes 🔧

#### Sandbox

- Bound ripgrep searches by @dcramer in [#1117](https://github.com/getsentry/junior/pull/1117)
- Reduce and measure search overhead by @dcramer in [#1110](https://github.com/getsentry/junior/pull/1110)

#### Other

- Remove a bunch of bundled skills by @dcramer in [#1120](https://github.com/getsentry/junior/pull/1120)

### Other

- Widen locations runtime column by @dcramer in [#1118](https://github.com/getsentry/junior/pull/1118)
- Standardize dashboard neutral text colors by @dcramer in [#1107](https://github.com/getsentry/junior/pull/1107)

## 0.117.0

### New Features ✨

- (agent) Add workspace image inspection by @dcramer in [#1098](https://github.com/getsentry/junior/pull/1098)
- (plugins) Add structured turn context by @dcramer in [#1089](https://github.com/getsentry/junior/pull/1089)

### Bug Fixes 🐛

- (chat) Continue active turns after compaction by @dcramer in [#1095](https://github.com/getsentry/junior/pull/1095)
- (oauth) Harden provider errors and callbacks by @jstar0 in [#1079](https://github.com/getsentry/junior/pull/1079)
- (sandbox) Install ripgrep through SPAL by @dcramer in [#1092](https://github.com/getsentry/junior/pull/1092)
- Make agent name configurable by @sentry-junior in [#1096](https://github.com/getsentry/junior/pull/1096)

### Internal Changes 🔧

- (deps-dev) Bump undici from 7.25.0 to 7.28.0 by @dependabot in [#1084](https://github.com/getsentry/junior/pull/1084)
- (sandbox) Simplify snapshot dependency resolution by @dcramer in [#1097](https://github.com/getsentry/junior/pull/1097)

## 0.116.1

### Bug Fixes 🐛

- (sandbox) Install ripgrep from pinned release by @dcramer in [#1090](https://github.com/getsentry/junior/pull/1090)

## 0.116.0

### Breaking Changes 🛠

- (chat) Store native agent history events by @dcramer in [#1087](https://github.com/getsentry/junior/pull/1087)

### New Features ✨

#### Tools

- Back sandbox search with ripgrep by @dcramer in [#1086](https://github.com/getsentry/junior/pull/1086)
- Add deferred queryConversationEvents tool by @sentry-junior in [#1072](https://github.com/getsentry/junior/pull/1072)
- Describe approval proposals by @dcramer in [#1064](https://github.com/getsentry/junior/pull/1064)

#### Other

- (api) Add personal access tokens by @sentry-junior in [#1080](https://github.com/getsentry/junior/pull/1080)
- (github) Show conversation pull requests by @sentry-junior in [#1081](https://github.com/getsentry/junior/pull/1081)

### Bug Fixes 🐛

#### Sandbox

- Cancel file tools with agent turn by @dcramer in [#1067](https://github.com/getsentry/junior/pull/1067)
- Keep sandbox alive during long commands by @sentry-junior in [#1071](https://github.com/getsentry/junior/pull/1071)

#### Other

- (context) Preserve active instruction during compaction by @sentry-junior in [#1077](https://github.com/getsentry/junior/pull/1077)
- (dashboard) Clarify tool call metadata by @sentry-junior in [#1070](https://github.com/getsentry/junior/pull/1070)
- (tools) Bound readFile output by @dcramer in [#1085](https://github.com/getsentry/junior/pull/1085)

### Internal Changes 🔧

- (dispatch) Route dispatches through conversation work by @dcramer in [#1059](https://github.com/getsentry/junior/pull/1059)
- (plugins) Remove declared capabilities by @sentry-junior in [#1083](https://github.com/getsentry/junior/pull/1083)

## 0.115.0

### Breaking Changes 🛠

- (dashboard) Add dedicated System plugin pages by @dcramer in [#1058](https://github.com/getsentry/junior/pull/1058)

### New Features ✨

- (dashboard) Show continuation summaries by @dcramer in [#1056](https://github.com/getsentry/junior/pull/1056)
- (slack) Isolate cross-actor follow-up turns by @dcramer in [#1057](https://github.com/getsentry/junior/pull/1057)
- (tools) Declare approval modes by @dcramer in [#1055](https://github.com/getsentry/junior/pull/1055)

### Bug Fixes 🐛

- (cli) Continue local chat after account sign-in by @dcramer in [#1054](https://github.com/getsentry/junior/pull/1054)
- (github) Show median PR cost in ops repo grid by @sentry-junior in [#1049](https://github.com/getsentry/junior/pull/1049)

### Internal Changes 🔧

- Cap code files at 1,000 lines by @dcramer in [#1060](https://github.com/getsentry/junior/pull/1060)

## 0.114.0

### New Features ✨

- (dashboard) Improve collapsed tool call rendering by @dcramer in [#1046](https://github.com/getsentry/junior/pull/1046)

### Bug Fixes 🐛

- (agent) Enforce context window compaction by @dcramer in [#1045](https://github.com/getsentry/junior/pull/1045)
- (ai) Handle invalid structured responses by @dcramer in [#1043](https://github.com/getsentry/junior/pull/1043)
- (conversations) Preserve transcript formatting by @dcramer in [#1044](https://github.com/getsentry/junior/pull/1044)
- (runtime) Separate turn routes from handoffs by @sentry-junior in [#1037](https://github.com/getsentry/junior/pull/1037)

## 0.113.0

### New Features ✨

- (github) Track PR and issue conversation costs by @sentry-junior in [#1040](https://github.com/getsentry/junior/pull/1040)

### Bug Fixes 🐛

- (agent) Prevent duplicate replies after cooperative yield by @dcramer in [#1042](https://github.com/getsentry/junior/pull/1042)
- (provider) Normalize terminal failures by @sentry-junior in [#907](https://github.com/getsentry/junior/pull/907)

### Internal Changes 🔧

- (dashboard) Paginate conversation transcripts by @sentry-junior in [#1017](https://github.com/getsentry/junior/pull/1017)
- (evals) Gate runs on eval changes or label by @sentry-junior in [#1039](https://github.com/getsentry/junior/pull/1039)

## 0.112.0

### New Features ✨

- (auth) Include model intent in all authorization requests by @sentry-junior in [#1024](https://github.com/getsentry/junior/pull/1024)
- (dashboard) Add profile metric charts by @sentry-junior in [#1035](https://github.com/getsentry/junior/pull/1035)

### Bug Fixes 🐛

- (agent) Stop resource watches when users ask by @dcramer in [#1032](https://github.com/getsentry/junior/pull/1032)
- (dashboard) Break down cost by model by @sentry-junior in [#1034](https://github.com/getsentry/junior/pull/1034)
- (github) Simplify dashboard activity reporting by @dcramer in [#1033](https://github.com/getsentry/junior/pull/1033)

### Internal Changes 🔧

- (oauth) Complete headless MCP auth fixture by @dcramer in [#847](https://github.com/getsentry/junior/pull/847)

## 0.111.0

### Bug Fixes 🐛

#### Runtime

- Keep deferred messages out of active turns by @sentry-junior in [#1014](https://github.com/getsentry/junior/pull/1014)
- Derive deadlines from Nitro max duration by @sentry-junior in [#1029](https://github.com/getsentry/junior/pull/1029)

#### Other

- (dashboard) Reflect expanded tool call groups by @sentry-junior in [#1028](https://github.com/getsentry/junior/pull/1028)
- (evals) Stabilize model-backed scenarios by @dcramer in [#1022](https://github.com/getsentry/junior/pull/1022)
- (sandbox) Recover safely from unavailable sessions by @dcramer in [#1012](https://github.com/getsentry/junior/pull/1012)

### Internal Changes 🔧

- (github) Cover interrupted push reconciliation by @sentry-junior in [#919](https://github.com/getsentry/junior/pull/919)
- (runtime) Continue paused work in the same worker by @dcramer in [#1023](https://github.com/getsentry/junior/pull/1023)

## 0.110.0

### New Features ✨

- (agent-browser) Add visual web QA skill by @dcramer in [#1020](https://github.com/getsentry/junior/pull/1020)
- (api) Authorize private transcripts for participants by @sentry-junior in [#981](https://github.com/getsentry/junior/pull/981)
- (reporting) Render plugin chart widgets by @sentry-junior in [#1010](https://github.com/getsentry/junior/pull/1010)

### Bug Fixes 🐛

#### Dashboard

- Show model handoff details by @sentry-junior in [#1016](https://github.com/getsentry/junior/pull/1016)
- Simplify plugin inventory by @sentry-junior in [#1018](https://github.com/getsentry/junior/pull/1018)

#### Other

- (auth) Catch authorization pauses inside agent spans by @sentry-junior in [#1015](https://github.com/getsentry/junior/pull/1015)
- (github) Enforce authoritative commit coauthors by @sentry-junior in [#1021](https://github.com/getsentry/junior/pull/1021)

### Documentation 📚

- Clarify repository agent guidance by @dcramer in [#1026](https://github.com/getsentry/junior/pull/1026)

### Internal Changes 🔧

- (queue) Use conversation IDs in callbacks by @dcramer in [#1019](https://github.com/getsentry/junior/pull/1019)

## 0.109.0

### Breaking Changes 🛠

- (upgrade) Use Drizzle migrations exclusively by @dcramer in [#1011](https://github.com/getsentry/junior/pull/1011)
- (vercel) Add deployment webhook subscriptions by @dcramer in [#1008](https://github.com/getsentry/junior/pull/1008)

### New Features ✨

- (dashboard) Render resource events structurally by @sentry-junior in [#1003](https://github.com/getsentry/junior/pull/1003)
- (docs) Add homepage customer logos by @sentry-junior in [#1001](https://github.com/getsentry/junior/pull/1001)
- (telemetry) Report Junior package version by @sentry-junior in [#905](https://github.com/getsentry/junior/pull/905)

### Bug Fixes 🐛

#### Dashboard

- Simplify and align conversation metrics by @sentry-junior in [#1013](https://github.com/getsentry/junior/pull/1013)
- Render transcript markdown hard breaks by @sentry-junior in [#1006](https://github.com/getsentry/junior/pull/1006)
- Render tool results in transcripts by @dcramer in [#999](https://github.com/getsentry/junior/pull/999)

#### Github

- Report work outcomes instead of open counts by @sentry-junior in [#1004](https://github.com/getsentry/junior/pull/1004)
- Use user credentials for asset uploads by @sentry-junior in [#1002](https://github.com/getsentry/junior/pull/1002)

#### Other

- (agent) Trust event summaries and clarify GitHub auth by @dcramer in [#1005](https://github.com/getsentry/junior/pull/1005)
- (mcp) Skip credentialless provider restoration by @dcramer in [#1009](https://github.com/getsentry/junior/pull/1009)
- (slack) Restore conversation footers on assistant replies by @sentry-junior in [#986](https://github.com/getsentry/junior/pull/986)

### Documentation 📚

- (start-here) Restore agent onboarding runbook by @sentry-junior in [#996](https://github.com/getsentry/junior/pull/996)

### Internal Changes 🔧

- (docs) Bump starlight theme to 0.9.1 by @sentry-junior in [#1007](https://github.com/getsentry/junior/pull/1007)
- (logging) Decouple async log context by @sentry-junior in [#970](https://github.com/getsentry/junior/pull/970)
- (runtime) Simplify resumed turn commits by @dcramer in [#995](https://github.com/getsentry/junior/pull/995)

## 0.108.0

### New Features ✨

- (dashboard) Archive conversations from sidebar by @dcramer in [#988](https://github.com/getsentry/junior/pull/988)
- (github) Add issue and PR outcome analytics by @dcramer in [#990](https://github.com/getsentry/junior/pull/990)

### Bug Fixes 🐛

#### Dashboard

- Show plugin reports above capability inventories by @sentry-junior in [#998](https://github.com/getsentry/junior/pull/998)
- Remove conversation status badges by @dcramer in [#997](https://github.com/getsentry/junior/pull/997)

#### Other

- (agent) Continue after execution-slice timeouts by @dcramer in [#977](https://github.com/getsentry/junior/pull/977)
- (conversations) Project compacted history consistently by @dcramer in [#989](https://github.com/getsentry/junior/pull/989)
- (identity) Use canonical user names in conversations by @dcramer in [#983](https://github.com/getsentry/junior/pull/983)
- (runtime) Validate durable state boundaries by @dcramer in [#994](https://github.com/getsentry/junior/pull/994)
- (sandbox) Avoid command log lookup races by @dcramer in [#992](https://github.com/getsentry/junior/pull/992)
- (scheduler) Compute next runs from structured intent by @dcramer in [#984](https://github.com/getsentry/junior/pull/984)
- (self-update) Use GitHub release notes for release context by @sentry-junior in [#985](https://github.com/getsentry/junior/pull/985)
- (slack) Cancel resource watches on thread stop by @dcramer in [#987](https://github.com/getsentry/junior/pull/987)
- (state) Connect adapter lazily before operations by @schibrikov in [#980](https://github.com/getsentry/junior/pull/980)

### Internal Changes 🔧

- (agent) Stabilize wall-clock provider retry timer wait by @sentry-junior in [#991](https://github.com/getsentry/junior/pull/991)
- (docs) Bump starlight theme to 0.8.0 by @sentry-junior in [#1000](https://github.com/getsentry/junior/pull/1000)
- (evals) Cover OAuth connection and refresh flows by @dcramer in [#993](https://github.com/getsentry/junior/pull/993)

## 0.107.1

### Bug Fixes 🐛

- (migrations) Preserve history without compaction summary by @dcramer in [#982](https://github.com/getsentry/junior/pull/982)

## 0.107.0

### Breaking Changes 🛠

- (conversations) Unify durable conversation history by @dcramer in [#916](https://github.com/getsentry/junior/pull/916)

### New Features ✨

#### Dashboard

- Break down token usage by model by @sentry-junior in [#962](https://github.com/getsentry/junior/pull/962)
- Show typing indicator for active turns by @sentry-junior in [#961](https://github.com/getsentry/junior/pull/961)

#### Github

- Track Junior pull request outcomes by @dcramer in [#976](https://github.com/getsentry/junior/pull/976)
- Add pull request update tool by @sentry-junior in [#963](https://github.com/getsentry/junior/pull/963)

#### Other

- (agent) Deliver completed assistant messages by @dcramer in [#969](https://github.com/getsentry/junior/pull/969)

### Bug Fixes 🐛

#### Agent

- Force handoff profile to high reasoning by @dcramer in [#978](https://github.com/getsentry/junior/pull/978)
- Route complex turns through execution profiles by @dcramer in [#974](https://github.com/getsentry/junior/pull/974)
- Hide tool-call narration from replies by @dcramer in [#972](https://github.com/getsentry/junior/pull/972)
- Preserve generated artifact paths by @dcramer in [#971](https://github.com/getsentry/junior/pull/971)
- Align model defaults and eval contracts by @dcramer in [#964](https://github.com/getsentry/junior/pull/964)

#### Other

- (memory) Reuse semantic preference duplicates by @dcramer in [#973](https://github.com/getsentry/junior/pull/973)
- (slack) Resume turns after transient reply failures by @dcramer in [#975](https://github.com/getsentry/junior/pull/975)

### Internal Changes 🔧

#### Evals

- Organize and shard end-to-end suites by @sentry-junior in [#968](https://github.com/getsentry/junior/pull/968)
- Accept explicit Slack URL links by @dcramer in [#967](https://github.com/getsentry/junior/pull/967)
- Add isolated global sandbox egress by @dcramer in [#943](https://github.com/getsentry/junior/pull/943)
