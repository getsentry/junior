# Temporary timing instrumentation; never committed.
import sys,re
root=sys.argv[1]+'/packages/junior/src/'
LOG='''function __perfLog(kind: string, ms: number): void {
  const w = (globalThis as any).__vitest_worker__;
  const file = w?.filepath ?? w?.ctx?.files?.[0]?.filepath ?? w?.ctx?.files?.[0] ?? "";
  __appendFileSync(process.env["PERF_LOG"] ?? "/tmp/perf/inst.log", kind + " " + ms.toFixed(2) + " " + String(file).replace(/.*packages.junior./, "") + String.fromCharCode(10));
}
'''
IMP='import { appendFileSync as __appendFileSync } from "node:fs";\n'
p=root+'app/context.ts'; s=IMP+open(p).read()
s=s.replace('export function createAppContext(','function __createAppContext(',1)
s+='\n'+LOG+'''export function createAppContext(input: AppContextInput): AppContext {
  const t = performance.now();
  try { return __createAppContext(input); } finally { __perfLog("ctx", performance.now() - t); }
}
'''
open(p,'w').write(s)
p=root+'chat/plugins/registry.ts'; s=IMP+open(p).read()
old='  const state = buildLoadedPluginState(source, runtime.pluginConfig);'
assert old in s
s=s.replace(old,'  const __t = performance.now();\n  const state = buildLoadedPluginState(source, runtime.pluginConfig);\n  __perfLog("load", performance.now() - __t);')
s+='\n'+LOG
open(p,'w').write(s)
p=root+'app.ts'; s=IMP+open(p).read()
s=s.replace('export async function createApp(\n  options?: JuniorAppOptions,\n): Promise<JuniorApp> {','async function __createApp(\n  options?: JuniorAppOptions,\n): Promise<JuniorApp> {',1)
s+='\n'+LOG+'''export async function createApp(options?: JuniorAppOptions): Promise<JuniorApp> {
  const t = performance.now();
  try { return await __createApp(options); } finally { __perfLog("createApp", performance.now() - t); }
}
'''
open(p,'w').write(s)
print("ok")
