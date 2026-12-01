# Thread the app through main's new getAppContext() callers in src, at the
# commit before the getter's delete. Each edit asserts that its text exists.
import re, sys
def rep(f, old, new, n=1):
    s = open(f).read()
    c = s.count(old)
    if c < n: sys.exit(f'MISSING {f}: {old[:80]!r} ({c})')
    s = s.replace(old, new) if n == 0 or n > 1 else s.replace(old, new, 1)
    open(f, 'w').write(s)
def imp(f):
    s = open(f).read()
    if re.search(r'\btype AppContext\b|import type \{[^}]*\bAppContext\b', s): return
    open(f, 'w').write('import type { AppContext } from "@/app/context-types";\n' + s)
S = 'src/'
rep(S+'api/conversations/create.ts', 'getSpaceRoot(getAppContext(), space.id)', 'getSpaceRoot(app, space.id)')
rep(S+'api/conversations/space.ts', 'getSpaceRoot(getAppContext(), target.id)', 'getSpaceRoot(app, target.id)')
rep(S+'api/spaces/archive.ts', 'getSpaceRoot(getAppContext(), spaceId)', 'getSpaceRoot(options.app, spaceId)')
f = S+'api/conversations/questions.ts'
rep(f, 'export async function requireConversationQuestions(\n  sql: JuniorSqlExecutor,', 'export async function requireConversationQuestions(\n  app: Pick<AppContext, "config" | "slackUsers" | "sql" | "state">,')
rep(f, '): Promise<ConversationQuestionsReport> {\n  const db = sql.db();', '): Promise<ConversationQuestionsReport> {\n  const { sql } = app;\n  const db = sql.db();')
rep(f, 'resolveMentions(\n      getAppContext(),', 'resolveMentions(\n      app,')
imp(f)
rep(S+'api/conversations/routes.ts', 'requireConversationQuestions(\n          options.app.sql,', 'requireConversationQuestions(\n          options.app,')
f = S+'chat/agent/skills.ts'
rep(f, 'export async function recordLoadedSkill(\n  conversationId: string,', 'export async function recordLoadedSkill(\n  app: Pick<AppContext, "sql" | "stores">,\n  conversationId: string,')
rep(f, 'recordSkillLoaded(getAppContext(), {', 'recordSkillLoaded(app, {')
rep(f, 'incrementStat(getAppContext(), {', 'incrementStat(app, {')
imp(f)
f = S+'chat/agent/tools.ts'
rep(f, 'await recordLoadedSkill(\n          args.run.conversationId,', 'await recordLoadedSkill(\n          args.app,\n          args.run.conversationId,')
rep(f, 'isExperimentalFeatureEnabled(\n    getAppContext(),', 'isExperimentalFeatureEnabled(\n    app,')
rep(S+'turn-steps/tools.ts', 'recordLoadedSkill(\n          turn.conversationId,', 'recordLoadedSkill(\n          deps.app,\n          turn.conversationId,')
f = S+'chat/automations/tool-destination.ts'
rep(f, 'export async function automationDeliveryTarget(\n  context: AutomationToolContext,', 'export async function automationDeliveryTarget(\n  app: Pick<AppContext, "config" | "plugins" | "slackBotTeamIds" | "stores">,\n  context: AutomationToolContext,')
rep(f, 'namedChannelId(\n      getAppContext(),', 'namedChannelId(\n      app,')
rep(f, 'async function namedChannelId(\n  app: Pick<AppContext, "plugins" | "stores">,', 'async function namedChannelId(\n  app: Pick<AppContext, "config" | "plugins" | "slackBotTeamIds" | "stores">,')
rep(f, 'resolveBotSlackTeamId(getAppContext())', 'resolveBotSlackTeamId(app)')
rep(S+'chat/automations/tools/create.ts', 'automationDeliveryTarget(\n        context,', 'automationDeliveryTarget(\n        app,\n        context,')
rep(S+'chat/automations/tools/update.ts', 'automationDeliveryTarget(context, input.destination)', 'automationDeliveryTarget(app, context, input.destination)')
f = S+'chat/automations/tools/list-runs.ts'
rep(f, 'export function createListAutomationRunsTool(context: {\n  app: Pick<AppContext, "config" | "plugins" | "state">;', 'export function createListAutomationRunsTool(context: {\n  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">;')
rep(f, 'readRootAutomationRun(getAppContext(), context.conversationId)', 'readRootAutomationRun(context.app, context.conversationId)')
rep(f, 'getDashboardConversationLink(\n            getAppContext(),', 'getDashboardConversationLink(\n            context.app,')
f = S+'chat/events/notification.ts'
rep(f, 'async function authorIsCreator(\n  creator: Actor | undefined,', 'async function authorIsCreator(\n  app: Pick<AppContext, "sql" | "state">,\n  creator: Actor | undefined,')
rep(f, 'readActorIdentity(getAppContext(), creator)', 'readActorIdentity(app, creator)')
rep(f, 'readActorIdentity(getAppContext(), author.actor)', 'readActorIdentity(app, author.actor)')
f = S+'chat/ingress/slack-webhook.ts'
rep(f, 'persistSlackMentionWithLock(getAppContext(), {', 'persistSlackMentionWithLock(args.services.app, {')
f = S+'chat/slack/channel-audience.ts'
rep(f, 'export async function slackChannelTarget(channel: string): Promise<Target> {', 'export async function slackChannelTarget(\n  app: Pick<AppContext, "config">,\n  channel: string,\n): Promise<Target> {')
rep(f, 'getConversationInfo(getAppContext(), channelId)', 'getConversationInfo(app, channelId)')
imp(f)
f = S+'chat/slack/channel-facts.ts'
rep(f, 'export async function resolveSlackChannelFacts(\n  message: Message,', 'export async function resolveSlackChannelFacts(\n  app: Pick<AppContext, "config">,\n  message: Message,')
rep(f, 'getConversationInfo(getAppContext(), slackChannelId)', 'getConversationInfo(app, slackChannelId)')
imp(f)
rep(S+'chat/tools/runtime/list-agents.ts', 'readConversationAutomationRun(getAppContext(), context.conversationId)', 'readConversationAutomationRun(app, context.conversationId)')
f = S+'chat/inbox-items/store.ts'
rep(f, 'export async function insertInboxItem(\n  db: JuniorDatabase,', 'export async function insertInboxItem(\n  app: Pick<AppContext, "plugins">,\n  db: JuniorDatabase,')
rep(f, 'subjectOwnerId(getAppContext())', 'subjectOwnerId(app)')
print('batch1 ok')
# Batch 2: turn steps, Guardian, heartbeat.
f = S+'turn-steps/auth-callback.ts'
rep(f, 'export async function resumeSignInTurn(\n  ctx: EngineContext,', 'export async function resumeSignInTurn(\n  app: Pick<AppContext, "stores">,\n  ctx: EngineContext,')
rep(f, 'recordAuthorizationCompleted(getAppContext(), {', 'recordAuthorizationCompleted(app, {')
imp(f)
rep(S+'handlers/oauth-callback.ts', 'resumeSignInTurn(options.engineCtx, coreTurn, {', 'resumeSignInTurn(app, options.engineCtx, coreTurn, {')
f = S+'turn-steps/sign-in-ended.ts'
rep(f, 'closeWebPrompt({ actorId, conversationId, turnId })', 'closeWebPrompt(ctx, { actorId, conversationId, turnId })')
rep(f, 'async function closeWebPrompt(args: {\n  actorId: string;\n  conversationId: string;\n  turnId: string;\n}): Promise<void> {', 'async function closeWebPrompt(\n  ctx: Pick<EngineContext, "state">,\n  args: {\n    actorId: string;\n    conversationId: string;\n    turnId: string;\n  },\n): Promise<void> {')
rep(f, 'getWebAuthorization(getAppContext(), args)', 'getWebAuthorization(ctx, args)')
rep(f, 'deleteWebAuthorization(getAppContext(), args)', 'deleteWebAuthorization(ctx, args)')
f = S+'turn-steps/skills.ts'
rep(f, 'export async function findTurnSkills(\n  turn:', 'export async function findTurnSkills(\n  app: Pick<AppContext, "catalog" | "config" | "stores">,\n  turn:')
rep(f, 'discoverRunSkills(getAppContext(), {})', 'discoverRunSkills(app, {})')
rep(f, 'loadConversationSkillNames(getAppContext(), turn.conversationId)', 'loadConversationSkillNames(app, turn.conversationId)')
imp(f)
f = S+'turn-steps/tools.ts'
rep(f, 'findTurnSkills(turn, requester)', 'findTurnSkills(deps.app, turn, requester)')
rep(f, 'createSearchToolsTool(\n    getAppContext(),', 'createSearchToolsTool(\n    deps.app,')
rep(f, 'createWebSearchTool(\n      getAppContext(),', 'createWebSearchTool(\n      deps.app,')
f = S+'turn-steps/thread-context.ts'
rep(f, 'async function loadThreadContext(\n  deps: Pick<EngineContext, "executor">,', 'async function loadThreadContext(\n  deps: Pick<EngineContext, "executor"> & { app: Pick<AppContext, "stores"> },')
rep(f, 'export function threadContextFragment(\n  deps: Pick<EngineContext, "executor">,', 'export function threadContextFragment(\n  deps: Pick<EngineContext, "executor"> & { app: Pick<AppContext, "stores"> },')
rep(f, 'hydrateConversationMessages(getAppContext(), {', 'hydrateConversationMessages(deps.app, {')
rep(f, 'buildTurnThreadContext(getAppContext(), {', 'buildTurnThreadContext(deps.app, {')
imp(f)
f = S+'turn-steps/tool-context.ts'
rep(f, 'createPluginEgress(getAppContext(), {', 'createPluginEgress(deps.app, {')
rep(f, 'readIdentityByIdFromSql(\n        getAppContext(),', 'readIdentityByIdFromSql(\n        deps.app,')
f = S+'turn-steps/capability-sections.ts'
rep(f, 'export function capabilitySectionsFragment(app: StepToolPlans) {', 'export function capabilitySectionsFragment(\n  app: StepToolPlans & Pick<AppContext, "catalog" | "config">,\n) {')
rep(f, 'discoverRunSkills(getAppContext(), {})', 'discoverRunSkills(app, {})')
imp(f)
f = S+'turn-steps/ingress.ts'
rep(f, 'async function slackFacts(\n  message: InboundMessage,', 'async function slackFacts(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"\n  >,\n  message: InboundMessage,')
rep(f, 'resolveSlackChannelFacts(\n    slackMessage,', 'resolveSlackChannelFacts(\n    app,\n    slackMessage,')
rep(f, 'resolveDestinationVisibility(getAppContext(), {', 'resolveDestinationVisibility(app, {')
rep(f, 'slackActor(\n      getAppContext(),', 'slackActor(\n      app,')
rep(f, 'async function slackActor(\n  app: Pick<AppContext, "config" | "plugins" | "slackUsers">,', 'async function slackActor(\n  app: Pick<AppContext, "config" | "plugins" | "slackUsers" | "sql" | "state">,')
rep(f, 'resolveActorIdentityId(\n      getAppContext(),', 'resolveActorIdentityId(\n      app,')
rep(f, 'saveSlackActorAvatar(getAppContext(), actor)', 'saveSlackActorAvatar(app, actor)')
rep(f, 'return await slackFacts(message, context);', 'return await slackFacts(app, message, context);')
rep(f, 'async function inputFacts(\n  app: Pick<AppContext, "config" | "state" | "stores">,', 'async function inputFacts(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"\n  >,')
rep(S+'chat/providers/slack/turn.ts', 'resolveSlackChannelFacts(message, channelId)', 'resolveSlackChannelFacts(app, message, channelId)')
f = S+'chat/guardian/agent/guardian.ts'
rep(f, 'export function createAgentGuardian(\n  options: {', 'export function createAgentGuardian(\n  app: Pick<AppContext, "stores">,\n  options: {')
rep(f, 'options.completeObject(getAppContext(), {', 'options.completeObject(app, {')
imp(f)
rep(S+'chat/agent/tools.ts', 'createAgentGuardian(options, batch)', 'createAgentGuardian(app, options, batch)')
f = S+'chat/guardian/call-facts.ts'
rep(f, 'export function guardianContext(args: {', 'export function guardianContext(\n  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,\n  args: {')
rep(f, 'createPluginCodeChanges(getAppContext(), args.plugin)', 'createPluginCodeChanges(app, args.plugin)')
rep(f, 'createPluginCache(getAppContext(), args.plugin)', 'createPluginCache(app, args.plugin)')
rep(f, 'createPluginEgress(getAppContext(), {', 'createPluginEgress(app, {')
imp(f)
rep(S+'chat/plugins/hooks/tools.ts', 'guardianContext({ plugin: pluginName, conversationIds })', 'guardianContext(context.app, { plugin: pluginName, conversationIds })')
f = S+'chat/plugins/mcp-call-guardian.ts'
rep(f, 'export async function mcpCallGuardian(args: {\n  plugins: GuardianPlugins;', 'export async function mcpCallGuardian(args: {\n  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;\n  plugins: GuardianPlugins;')
rep(f, 'guardianContext({\n          plugin: args.provider,', 'guardianContext(args.app, {\n          plugin: args.provider,')
imp(f)
f = S+'chat/guardian/gate.ts'
rep(f, 'export interface ToolActionReviewContext {\n', 'export interface ToolActionReviewContext {\n  /** What a plugin Guardian hook reads its facts with. */\n  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;\n')
rep(f, 'context: Pick<ToolActionReviewContext, "conversationIds" | "plugins">,\n): Promise<ActionDescription> {', 'context: Pick<ToolActionReviewContext, "app" | "conversationIds" | "plugins">,\n): Promise<ActionDescription> {')
rep(f, 'await mcpCallGuardian({\n        plugins: context.plugins,', 'await mcpCallGuardian({\n        app: context.app,\n        plugins: context.plugins,')
rep(f, '...guardianContext({\n        plugin,', '...guardianContext(context.app, {\n        plugin,')
imp(f)
f = S+'chat/task-execution/heartbeat.ts'
rep(f, 'export async function recoverConversationWork(\n  app: Pick<AppContext, "config" | "stores"> & { state: StateAdapter },', 'export async function recoverConversationWork(\n  app: Pick<AppContext, "config" | "plugins" | "stores"> & {\n    state: StateAdapter;\n  },')
rep(f, 'pruneActiveConversation(getAppContext(), {', 'pruneActiveConversation(app, {')
# Drop the now-unused getter imports.
import subprocess
for f in subprocess.run(['git','grep','-l','getAppContext','--','src'],capture_output=True,text=True).stdout.split():
    s = open(f).read()
    if 'getAppContext(' in s.replace('export function getAppContext(', ''): continue
    s2 = re.sub(r'import \{ getAppContext \} from "@/app/context";\n', '', s)
    s2 = re.sub(r'(import \{[^}]*?)\bgetAppContext,\s*', r'\1', s2)
    s2 = re.sub(r',\s*getAppContext(\s*\})', r'\1', s2)
    if s2 != s: open(f, 'w').write(s2)
print('batch2 ok')
# Batch 3: callers of the new parameters.
rep(S+'api/conversations/questions.ts', 'import type { JuniorSqlExecutor } from "@/db/db";\n', '')
f = S+'chat/inbox-items/store.ts'
rep(f, 'import { randomUUID } from "node:crypto";\n', 'import { randomUUID } from "node:crypto";\nimport type { AppContext } from "@/app/context-types";\n')
rep(S+'chat/automations/alert-items.ts', 'await insertInboxItem(tx, {', 'await insertInboxItem(app, tx, {')
rep(S+'chat/inbox-items/plugin.ts', 'await insertInboxItem(db, {', 'await insertInboxItem(app, db, {')
rep(S+'chat/inbox-items/tools/ask-user-question.ts', 'await insertInboxItem(db, {', 'await insertInboxItem(context.app, db, {')
f = S+'chat/inbox-items/reply-notice.ts'
rep(f, 'export async function upsertReplyNotice(\n  db: JuniorDatabase,', 'export async function upsertReplyNotice(\n  app: Pick<AppContext, "plugins">,\n  db: JuniorDatabase,')
rep(f, 'await insertInboxItem(db, {', 'await insertInboxItem(app, db, {')
imp(f)
rep(S+'chat/notifications/task.ts', 'await upsertReplyNotice(db, {', 'await upsertReplyNotice(app, db, {')
f = S+'chat/todos/inbox-items.ts'
rep(f, 'export async function syncTodoInboxItems(\n  db: JuniorDatabase,', 'export async function syncTodoInboxItems(\n  app: Pick<AppContext, "plugins">,\n  db: JuniorDatabase,')
rep(f, 'await insertInboxItem(db, {', 'await insertInboxItem(app, db, {')
imp(f)
rep(S+'chat/todos/store.ts', 'syncTodoInboxItems(tx, { conversationId, nowMs })', 'syncTodoInboxItems(app, tx, { conversationId, nowMs })')
f = S+'chat/automations/tool-destination.ts'
rep(f, 'export async function storedAutomationDeliveryTarget(\n  automation:', 'export async function storedAutomationDeliveryTarget(\n  app: Pick<AppContext, "config">,\n  automation:')
rep(f, 'slackChannelTarget(channel),', 'slackChannelTarget(app, channel),')
rep(f, 'await slackChannelTarget(channelId)', 'await slackChannelTarget(app, channelId)')
rep(f, 'await slackChannelTarget(context.destination.channelId)', 'await slackChannelTarget(app, context.destination.channelId)')
rep(S+'chat/automations/tools/run-now.ts', 'storedAutomationDeliveryTarget(current.task)', 'storedAutomationDeliveryTarget(app, current.task)')
rep(S+'chat/events/notification.ts', 'authorIsCreator(args.subscription.creator?.actor, args.author)', 'authorIsCreator(app, args.subscription.creator?.actor, args.author)')
rep(S+'chat/providers/slack/turn.ts', 'resolveSlackChannelFacts(app, message, channelId)', 'resolveSlackChannelFacts(deps.app, message, channelId)')
rep(S+'chat/slack/tools/canvas/create.ts', 'slackChannelTarget(context.destinationChannelId)', 'slackChannelTarget(app, context.destinationChannelId)')
rep(S+'chat/slack/tools/channel-join.ts', 'await slackChannelTarget(channelId)', 'await slackChannelTarget(app, channelId)')
rep(S+'turn-steps/ingress.ts', 'export async function appendCoreInboundMessage(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "queue" | "sql" | "state" | "stores"\n  >,', 'export async function appendCoreInboundMessage(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"\n  >,')
rep(S+'turn-steps/tool-review.ts', '  return createToolActionReview({\n    context: {\n      actor,', '  return createToolActionReview({\n    context: {\n      app,\n      actor,')
rep(S+'chat/agent/tools.ts', '  const actionReview = createToolActionReview({\n    context: {\n      actor: args.currentActor,', '  const actionReview = createToolActionReview({\n    context: {\n      app: args.app,\n      actor: args.currentActor,')
print('batch3 ok')
# Batch 4: Slack ingress reads the author's profile, so its callers give the
# Slack user cache.
f = S+'chat/task-execution/store.ts'
for name in ['appendAndEnqueueInboundMessage', 'appendAndEnqueueExclusiveInboundMessage']:
    rep(f, f'export async function {name}(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "queue" | "sql" | "state" | "stores"\n  >,', f'export async function {name}(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"\n  >,')
print('batch4 ok')
# Batch 5: the Turn lifecycle and the web input overloads take the same app.
OLD = '"config" | "plugins" | "queue" | "sql" | "state" | "stores"'
NEW = '"config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"'
f = S+'chat/conversations/web-input.ts'
s = open(f).read(); assert s.count(OLD) == 3, f; open(f, 'w').write(s.replace(OLD, NEW))
# The class and its factory, not loadTurnStart, which comes first.
f = S+'chat/conversations/turn-lifecycle.ts'
s = open(f).read(); i = s.index(OLD) + len(OLD); open(f, 'w').write(s[:i] + s[i:].replace(OLD, NEW))
print('batch5 ok')
# widen.py read class methods as the function above them: keep loadTurnStart.
rep(S+'chat/conversations/turn-lifecycle.ts', 'export async function loadTurnStart(\n  app: Pick<\n    AppContext,\n    "config" | "plugins" | "queue" | "sql" | "state" | "stores"\n  >,', 'export async function loadTurnStart(\n  app: Pick<AppContext, "sql" | "stores">,')
