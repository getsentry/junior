# Remove function parameters named `app` that tsc reports as unused (TS6133).
import re, sys, collections
errs = open(sys.argv[1]).read().splitlines(); byfile = collections.defaultdict(list)
for e in errs:
    m = re.match(r"(\S+?)\((\d+),(\d+)\): error TS6133: 'app' is declared but its value is never read", e)
    if m: byfile[m.group(1)].append((int(m.group(2)), int(m.group(3))))
for f, locs in byfile.items():
    L = open(f).read().split('\n'); text = '\n'.join(L)
    for ln, col in sorted(locs, reverse=True):
        off = sum(len(l) + 1 for l in L[:ln-1]) + col - 1
        m = re.compile(r'app\s*:\s*Pick<[^<>]*(?:<[^<>]*>[^<>]*)*>\s*(,\s*)?|app\s*:\s*AppContext\s*(,\s*)?').match(text, off)
        if not m: print('skip', f, ln); continue
        text = text[:off] + text[m.end():]; L = text.split('\n'); print('unparam', f, ln)
    open(f, 'w').write(text)

# Drop `import type { AppContext }` lines that tsc reports as unused (TS6196).
for e in errs:
    m = re.match(r"(\S+?)\((\d+),(\d+)\): error TS6196: 'AppContext' is declared but never used", e)
    if not m: continue
    f = m.group(1); L = open(f).read().split('\n'); i = int(m.group(2)) - 1
    if re.fullmatch(r'import type \{ AppContext \} from "@/app/context-types";', L[i]):
        del L[i]; open(f, 'w').write('\n'.join(L)); print('unimport', f)
    else: print('skip-import', f)
