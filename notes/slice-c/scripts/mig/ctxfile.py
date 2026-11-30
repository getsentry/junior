#!/usr/bin/env python3
"""Move a test file off getAppContext(): factories return the created context,
helpers take it as a first param, describes hold it in a local `let`.
usage: ctxfile.py FILE [--var NAME] [--factory FN ...] [--helper FN ...]"""
import re, sys, argparse
ap = argparse.ArgumentParser(); ap.add_argument("file"); ap.add_argument("--var", default="appContext")
ap.add_argument("--factory", nargs="*", default=[]); ap.add_argument("--helper", nargs="*", default=[])
ap.add_argument("--nodecl", action="store_true")
ap.add_argument("--extfactory", nargs="*", default=[])
a = ap.parse_args(); V = a.var
s = open(a.file).read()

def match_paren(s, i):  # s[i] == "("
    depth = 0; j = i; q = None
    while j < len(s):
        c = s[j]
        if q:
            if c == "\\": j += 2; continue
            if c == q: q = None
        elif c in "\"'`": q = c
        elif c == "(": depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0: return j
        j += 1
    raise ValueError("unbalanced")

for fn in a.factory:
    m = re.search(r"async function " + fn + r"\(([^)]*)\): Promise<void> \{", s)
    if not m: sys.exit(f"factory {fn} not found")
    s = s[:m.start()] + f"async function {fn}({m.group(1)}): Promise<AppContext> {{" + s[m.end():]
    k = s.index("await createApp(", m.start())
    # find statement start (line start)
    ls = s.rindex("\n", 0, k) + 1
    end = match_paren(s, k + len("await createApp"))
    stmt = s[ls:end + 1]
    indent = re.match(r"\s*", stmt).group(0)
    call = s[k:end + 1]
    s = s[:ls] + f"{indent}const {{ context }} = {call};\n{indent}return context" + s[end + 1:]
    s = re.sub(r"(?<!function )(?<![=.\w])await " + fn + r"\(", f"{V} = await {fn}(", s)

for fn in a.extfactory:
    s = re.sub(r"(?<![=.\w] )(?<![=.\w])await " + fn + r"\(", f"{V} = await {fn}(", s)

for fn in a.helper:
    m = re.search(r"function " + fn + r"\(", s)
    if not m: sys.exit(f"helper {fn} not found")
    p = m.end()
    if s[p] == ")": s = s[:p] + f"{V}: AppContext" + s[p:]
    elif s[p] == "\n": s = s[:p] + f"\n  {V}: AppContext," + s[p:]
    else: s = s[:p] + f"{V}: AppContext, " + s[p:]
    s = re.sub(r"(?<!function )(?<![.\w])" + fn + r"\((?!" + V + r": )", lambda mm: f"{fn}({V}, ", s)
    s = re.sub(r"\b" + fn + r"\(" + V + r", \)", f"{fn}({V})", s)

s = s.replace("getAppContext()", V)
s = re.sub(r'import \{ getAppContext \} from "@/app/context";\n', 'import type { AppContext } from "@/app/context";\n', s)
s = re.sub(r'import \{ getAppContext, ([^}]*)\} from "@/app/context";', r'import { \1} from "@/app/context";\nimport type { AppContext } from "@/app/context";', s)
if not a.nodecl:
    m = re.search(r'^describe\([^\n]*\{\n', s, re.M)
    if m and f"let {V}: AppContext" not in s:
        s = s[:m.end()] + f"  let {V}: AppContext;\n\n" + s[m.end():]
open(a.file, "w").write(s)
print("ok", a.file, s.count(V))
