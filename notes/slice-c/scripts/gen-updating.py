# Write the "Updating an open PR after this merges" section of the combined PR body.
# Inputs: origin/main and origin/jr/slice-c-combined (fetched), /tmp/jr/sigdiff.json
# (python3 /tmp/jr/sigdiff.py), /tmp/jr/headsup.tsv and /tmp/jr/pf-<n>.txt
# (/tmp/jr/headsup.sh). Refresh all three right before finalizing.
import json, os, re, subprocess

# MAIN and TOP override the refs, for a rebased top that is not pushed yet.
M = os.environ.get("MAIN", "origin/main")
T = os.environ.get("TOP", "origin/jr/slice-c-combined")
OUT = "/tmp/jr/report-updating-open-prs.md"
problems = []


def git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True,
                          cwd="/vercel/sandbox/repos/junior").stdout


def exported(ref, name):
    pat = rf"export (async )?(function\*? *|const |let |class |type |interface ){name}\b"
    return subprocess.run(["git", "grep", "-qE", pat, ref, "--", ":(glob)packages/**/src/**"],
                          cwd="/vercel/sandbox/repos/junior").returncode == 0


# Old getter -> what to write instead. The script checks that each old name was
# exported on main and is gone at the top, so a wrong row shows up as a problem.
GETTERS = [
    ("getChatConfig()", "app.config", ""),
    ("getSqlExecutor()", "app.sql", ""),
    ("getDb()", "app.sql.db()", "Call `.db()` at each use. Do not keep the result."),
    ("getConversationStore()", "app.stores.conversations", ""),
    ("getConversationEventStore()", "app.stores.events", ""),
    ("getConversationMessageSearchStore()", "app.stores.search", ""),
    ("getStateAdapter()", "app.state", ""),
    ("getConnectedStateContext()", "await app.state.connect(); app.state.redis()", ""),
    ("getDefaultRedisStateAdapterFor(adapter)", "connectedRedisStateAdapter(adapter)",
     "Returns `undefined` unless `adapter` is an app's state."),
    ("getQueueProvider()", "app.queue", ""),
    ("getVercelConversationWorkQueue()", "createVercelConversationWorkQueue(app)", ""),
    ("getAttachmentStorage()", "createAttachmentStorage(app.config.attachmentStorage)", ""),
    ("getProductionSlackAdapter()", "app.slackAdapter()", ""),
    ("getPlugins()", "app.plugins", ""),
    ("getSlackBotToken()", "app.config.slack.botToken", ""),
    ("getSlackSigningSecret()", "app.config.slack.signingSecret", ""),
    ("getSlackClientId()", "app.config.slack.clientId", ""),
    ("getSlackClientSecret()", "app.config.slack.clientSecret", ""),
    ("getSlackReactionConfig()", "app.config.slack.completedReactionEmoji, app.config.slack.processingReactionEmoji",
     "The `SlackReactionConfig` type is gone too."),
    ("getRuntimeMetadata().version", "app.config.deployment.commitSha", "The `RuntimeMetadata` type is gone too."),
    ("getTurnLifecycle()", "createTurnLifecycle(app)", ""),
    ("getEventCatalog()", "buildEventCatalog(app)", ""),
    ("closeDb()", "await app.close()", "Closes the app's state and SQL pool. A closed app throws on use. It does not open again."),
    ("disconnectStateAdapter()", "await app.close()", "Same as `closeDb()`."),
    ("getAppContext() in a test", "const app = useAppContext(); then app() in the test",
     "`useAppContext()` (`tests/fixtures/app-context.ts`) runs at describe level and returns a handle. Call the handle inside a test or hook to get that test's app."),
    ("getAppContext() / installAppContext() in src", "take app as a parameter", "The last PR of the stack deletes both."),
]

# Same name, now takes the app (or its config) first.
SAME_NAME = ["getRegistrations", "getSandboxProvider", "getConfigDefaults", "isExperimentalFeatureEnabled",
             "isEventEmbeddingsEnabled", "isWorkloadIdentityProvider", "shouldEmitDevAgentTrace",
             "dockerSandboxExtraCaFile", "memoryRegistration", "defaultTimezone"]

RENAMES = [
    ("getTurnLifecycle()", "createTurnLifecycle(app)"),
    ("getEventCatalog()", "buildEventCatalog(app)"),
    ("sendVercelPluginTask(message, options)", "createVercelPluginTaskSender(app)(message, options)"),
    ("dockerSandboxProvider", "createDockerSandboxProvider(app)"),
    ("vercelSandboxProvider", "createVercelSandboxProvider(app)"),
    ("vercelBackgroundCompactionQueue", "createVercelBackgroundCompactionQueue(app)"),
    ("readSlackAttachmentSource", "slackAttachmentSourceReader(app)"),
    ("turnPlacementRules", "createTurnPlacementRules(app)"),
]
MOVES = [
    ("recordAgentsInstructionsUpdated", "chat/conversations/projection.ts", "chat/conversations/agents-instructions-events.ts"),
    ("estimateHistoryTokens, estimateReplacementTokens", "chat/services/context-compaction.ts", "chat/services/context-compaction-tokens.ts"),
    ("InboxItemFilters, InboxItemPosition, InboxItemWaitingPosition, InboxItemClosedPosition", "chat/inbox-items/store.ts", "chat/inbox-items/search-filters.ts"),
]
GONE = [("pluginWaitReason", "turn-steps/auth-gate.ts"), ("CoreTurnLink", "chat/oauth-flow.ts"),
        ("closeConversationFixture", "tests/fixtures/conversation.ts"),
        ("createIndependentConversationWork", "tests/fixtures/acp-http.ts")]


def bare(expr):
    m = re.match(r"([A-Za-z_$][\w$]*)", expr)
    return m.group(1) if m else expr


rule = git("show", f"{T}:ast-grep/rules/no-host-globals-baseline.yml")
BANNED = set()
for rx in re.findall(r"regex: \^\(?([^$)]*)\)?\$", rule):
    BANNED |= set(rx.split("|"))


def errors_for(before):
    n = bare(before)
    if "test" in before:
        return "TS2305"
    if n in BANNED:
        return "ast-grep `no-host-globals` + TS2305"
    return "TS2305"


# Check the rows against the code.
for before, _, _ in GETTERS:
    if "src" in before or "test" in before:
        continue
    n = bare(before)
    if not exported(M, n):
        problems.append(f"{n} is not exported on main")
    if exported(T, n):
        problems.append(f"{n} is still exported at the top")
for old, new in RENAMES:
    if exported(T, bare(old)) or not exported(T, bare(new)):
        problems.append(f"rename {old} -> {new} does not match the top")
app_ctx_left = exported(T, "getAppContext") or exported(T, "installAppContext")

sig = {(k): (f, a, b) for f, k, a, b in json.load(open("/tmp/jr/sigdiff.json"))}
rows = json.load(open("/tmp/jr/sigdiff.json"))


def short(s):
    s = re.sub(r"/\*\*.*?\*/", "", s)
    s = s.replace("|", "\\|")
    s = re.sub(r"\s+", " ", s).strip()
    s = s.replace("< ", "<").replace(" >", ">")
    return s


PUBLIC = [("@sentry/junior/api", "readUserSettings"), ("@sentry/junior/api", "updateUserSettings"),
          ("@sentry/junior/api", "resolveViewerUser"), ("@sentry/junior/api", "readViewerAvatarUrl"),
          ("@sentry/junior/api", "updateViewerDisplayName"), ("@sentry/junior/api", "authenticatePersonalToken")]

out = []
w = out.append
w("## Updating an open PR after this merges")
w("")
w("Code on main no longer reads app services from module getters. Each caller gets the app (`AppContext`) passed in, or a `Pick` of the fields it uses. To update an open PR, merge main, then fix the errors below. Pass `app` down from the caller. Do not add a new getter or module state.")
w("")
w("### Removed getters")
w("")
w("| Before | After | Error you get | Note |")
w("| --- | --- | --- | --- |")
for before, after, note in GETTERS:
    b = f"`{before}`" if " in " not in before else f"`{before.split(' in ')[0]}` in {before.split(' in ')[1]}"
    a = ", ".join(f"`{x.strip()}`" for x in after.split(", ")) if after.startswith(("app.", "await", "create", "connected", "build")) or ", app." in after else after
    if after.startswith("const app"):
        a = "`const app = useAppContext();` at describe level, then `app()` in the test"
    if after == "take app as a parameter":
        a = "Take `app` as a parameter"
    w(f"| {b} | {a} | {errors_for(before)} | {note} |")
w("")
w("These keep their names but now take the app first:")
w("")
w("| Function | Before | After |")
w("| --- | --- | --- |")
for n in SAME_NAME:
    if n in sig:
        f, a, b = sig[n]
        w(f"| `{n}` | `({short(a)})` | `({short(b)})` |")
    else:
        problems.append(f"{n} signature did not change")
w("")
w("### Renamed functions")
w("")
w("| Before | After |")
w("| --- | --- |")
for old, new in RENAMES:
    w(f"| `{old}` | `{new}` |")
w("")
w("Moved, same name and signature (paths under `packages/junior/src/`):")
w("")
for names, a, b in MOVES:
    w(f"- `{names}`: `{a}` → `{b}`")
w("")
w("Deleted with no replacement: " + ", ".join(f"`{n}` (`{p}`)" for n, p in GONE) + ".")
w("")
w("### Breaking export signatures")
w("")
w("Public exports:")
w("")
w("| Export | Before | After |")
w("| --- | --- | --- |")
for pkg, n in PUBLIC:
    f, a, b = sig[n]
    w(f"| `{n}` (`{pkg}`) | `({short(a)})` | `({short(b)})` |")
w("| `JuniorAppOptions.conversationWork` (`@sentry/junior`) | `ConversationWorkCallbackOptions` | `(context: AppContext) => ConversationWorkCallbackOptions` |")
w("")
w("`createJuniorApi({ app })` is unchanged: it already took `{ app }` on main.")
w("")
w("Route factories under `src/api/`. Each one takes `{ app }` now:")
w("")
w("| Factory | Before | After |")
w("| --- | --- | --- |")
for f, k, a, b in rows:
    if "/api/" in f and k.startswith("create") and k.endswith("Routes"):
        w(f"| `{k}` | `({short(a)})` | `({short(b)})` |")
w("")
mcp = sorted(k for f, k, a, b in rows if "/api/mcp/tools/" in f)
w(f"The MCP tool registrars ({len(mcp)}: " + ", ".join(f"`{k}`" for k in mcp) + ") read `app` from `McpToolContext`, which now has an `app` field.")
w("")
def norm(s): return re.sub(r"\s+", "", s)
prepended = [r for r in rows if r[2] and norm(r[3]).endswith("," + norm(r[2]))
             or (not r[2] and "AppContext" in r[3])]
w(f"Internal exports: the stack changes the parameters of {len(rows)} exported functions in `packages/junior/src`. "
  f"{len(prepended)} of them only gain a first parameter, almost always `app: Pick<AppContext, …>`. "
  "TypeScript reports TS2554 at each call that lacks it. The others take `app` inside an options object, or drop a default that read a getter, as in `readObjectLinkTypes(app, plugins)`.")
w("")
w("### What you will see")
w("")
w("| You still have | Error | Where |")
w("| --- | --- | --- |")
w("| A removed getter whose name is still in the `no-host-globals` pattern (the table above says which) | Both: ast-grep `no-host-globals`, and TypeScript TS2305 (TS2724 when TypeScript suggests a similar name) | ast-grep checks only `packages/junior/src/**/*.ts`. TypeScript also checks `tests/` and `evals`. |")
w("| A removed getter in a test, or one outside the pattern (`closeDb`, `disconnectStateAdapter`, the renamed functions) | TypeScript only | |")
w("| A call of a same-name function without `app` | TypeScript TS2554 | Everywhere. These names left the ast-grep pattern, because the functions now take the app. |")
w("| A new getter call in a file that is in the rule's `ignores` list | `ast-grep-ignores:check` fails, because the file's match count no longer equals its baseline | `ast-grep/rules/no-host-globals-baseline.yml` |")
w("")
w("Examples, from a probe file at the top of the stack:")
w("")
w("```")
w("error[no-host-globals]: Do not read an app service from a module getter or a global. Take it from the app context that the composition root builds with createAppContext, and pass it in. ...")
w("  ┌─ packages/junior/src/zz/probe.ts:1:10")
w("1 │ import { getDb } from \"@/chat/db\";")
w("")
w("src/zz/probe.ts(1,10): error TS2305: Module '\"@/chat/db\"' has no exported member 'getDb'.")
w("src/zz/probe.ts(2,10): error TS2724: '\"@/chat/config\"' has no exported member named 'getChatConfig'. Did you mean 'ChatConfig'?")
w("src/zz/probe.ts(14,3): error TS2554: Expected 1 arguments, but got 0.        // defaultTimezone()")
w("src/zz/probe.ts(15,9): error TS2554: Expected 2 arguments, but got 1.        // readUserSettings(\"u1\")")
w("```")
w("")
w("You get TS2304 \"Cannot find name\" only after you delete the import and keep the call.")
w("")
w("### Open PRs that touch the same files")
w("")
w("Open PRs in getsentry/junior by authors other than sentry-junior, compared with the files that this PR changes. GitHub's file lists, read when this body was written. Paths are under `packages/junior/` unless they start with `packages/`.")
w("")
w("| PR | Author | Draft | Shared files |")
w("| --- | --- | --- | --- |")
for line in open("/tmp/jr/headsup.tsv"):
    n, a, d, c, tot, title = line.rstrip("\n").split("\t")
    shared = sorted(set(open(f"/tmp/jr/pf-{n}.txt").read().split()) & set(open("/tmp/jr/stack-files.txt").read().split()))
    listing = ", ".join(f"`{s.replace('packages/junior/', '')}`" for s in shared) if len(shared) <= 4 else f"{len(shared)} of {tot}"
    w(f"| getsentry/junior#{n} | {a.replace('app/', '') + ' (app)' if a.startswith('app/') else a} | {'yes' if d == 'true' else 'no'} | {listing} |")
w("")
open(OUT, "w").write("\n".join(out) + "\n")
print(OUT, len("\n".join(out)), "chars")
print("getAppContext/installAppContext still exported at the top:", app_ctx_left)
print("problems:", problems or "none")
