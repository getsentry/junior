# On TS2304 "Cannot find name 'app'", add an app param to the enclosing
# function, typed as in the commit being picked (argv[1]), else "plugins".
import re, sys, subprocess, collections
rev, errs = sys.argv[1], open(sys.argv[2]).read().splitlines()
byfile = collections.defaultdict(set)
for e in errs:
    m = re.match(r"(\S+?)\((\d+),(\d+)\): error TS2304: Cannot find name 'app'", e)
    if m: byfile[m.group(1)].add(int(m.group(2)))
DECL = re.compile(r'function\*?\s+([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(()')
for f, lines in byfile.items():
    # A test helper reads getAppContext(); it does not grow an app param.
    if f.startswith("tests/"): continue
    text = open(f).read()
    theirs = subprocess.run(['git', 'show', f'{rev}:packages/junior/{f}'], capture_output=True, text=True).stdout
    done = set()
    for ln in sorted(lines, reverse=True):
        off = sum(len(l) + 1 for l in text.split('\n')[:ln-1])
        decls = [m for m in DECL.finditer(text, 0, off)]
        if not decls: print('skip', f, ln); continue
        d = decls[-1]; name = d.group(1) or d.group(2)
        if name in done: continue
        t = re.search(r'(?:function\*?\s+' + re.escape(name) + r'|' + re.escape(name) + r'\s*=\s*(?:async\s*)?)\s*(?:<[^()]*>)?\s*\(\s*app:\s*(Pick<[^<>]*>|AppContext)\s*[,)]', theirs)
        typ = t.group(1).strip() if t else 'Pick<AppContext, "plugins">'
        sep = '' if re.match(r'\s*\)', text[d.end():]) else ', '
        text = text[:d.end()] + f'app: {typ}' + sep + text[d.end():]
        done.add(name); print('addparam', f, name, typ)
    if 'AppContext' in text and not re.search(r'import (type )?\{[^}]*\bAppContext\b', text):
        text = 'import type { AppContext } from "@/app/context-types";\n' + text
    open(f, 'w').write(text)
