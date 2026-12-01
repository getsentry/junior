# Thread the app through main's sign-in fixture and its two test files.
import re
p='tests/fixtures/turn-sign-in.ts'; s=open(p).read()
s=s.replace('import { getAppContext } from "@/app/context";\n','import type { AppContext } from "@/app/context";\n')
s=s.replace('export function egressBash(credentials: CredentialContext): ToolDefinition {','export function egressBash(\n  app: AppContext,\n  credentials: CredentialContext,\n): ToolDefinition {')
a=s.index('export function egressBash('); b=s.index('export function bashCallReply')
s=s[:a]+s[a:b].replace('getAppContext()','app')+s[b:]
s=s.replace('export async function createSignInHarness(\n  tool:','export async function createSignInHarness(\n  app: AppContext,\n  tool:')
a=s.index('export async function createSignInHarness('); b=s.index('export function signInRequest')
s=s[:a]+s[a:b].replace('const deps = { executor: getAppContext().sql, app: getAppContext() };','const deps = { executor: app.sql, app };').replace('createTurnHarness(getAppContext(),','createTurnHarness(app,')+s[b:]
s=s.replace('export const callbackOptions = () => ({\n  botName: getAppContext().config.bot.userName,\n  catalog: getAppContext().catalog,\n});','export const callbackOptions = (app: Pick<AppContext, "catalog" | "config">) => ({\n  botName: app.config.bot.userName,\n  catalog: app.catalog,\n});')
s=s.replace('export function createSignInHelpers(current: () => TurnHarness) {','export function createSignInHelpers(\n  app: () => AppContext,\n  current: () => TurnHarness,\n) {')
a=s.index('export function createSignInHelpers(')
s=s[:a]+s[a:].replace('getAppContext()','app()').replace('...callbackOptions(),','...callbackOptions(app()),')
assert 'getAppContext' not in s
open(p,'w').write(s)
for p in ['tests/integration/turn-auth-callback.test.ts','tests/integration/turn-auth-gate.test.ts']:
    s=open(p).read()
    s=s.replace('createSignInHelpers(() => harness)','createSignInHelpers(testApp, () => harness)')
    s=s.replace('async function startHarness(\n  ...args: Parameters<typeof createSignInHarness>\n): Promise<void> {\n  harness = await createSignInHarness(...args);\n}','async function startHarness(\n  tool?: Parameters<typeof createSignInHarness>[1],\n  afterGate?: Parameters<typeof createSignInHarness>[2],\n): Promise<void> {\n  harness = await createSignInHarness(testApp(), tool, afterGate);\n}')
    s=re.sub(r'\begressBash\(credentialContext\)','egressBash(testApp(), credentialContext)',s)
    s=s.replace('callbackOptions(),','callbackOptions(testApp()),')
    open(p,'w').write(s)
