# Remove function parameters named `app` that tsc reports as unused (TS6133).
import re, sys, collections, os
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
        # Keep params that the commit's base already had; report them instead.
        head = text[max(0, off-400):off]
        nm = re.findall(r'(?:function\s+|\b)([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*\(\s*$', head)
        if os.environ.get('BASE_REV') and nm:
            import subprocess
            base = subprocess.run(['git', 'show', os.environ['BASE_REV'] + ':' + os.path.relpath(os.path.abspath(f), os.environ['REPO_ROOT'])], capture_output=True, text=True).stdout
            if re.search(r'(?:function\*?\s+' + re.escape(nm[-1]) + r'|' + re.escape(nm[-1]) + r'\s*=\s*(?:async\s*)?)\s*(?:<[^()]*>)?\s*\(\s*app\s*:', base):
                print('keep-base', f, ln, nm[-1]); continue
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

# Drop `getAppContext` imports that tsc reports as unused after the arg drops.
for e in errs:
    m = re.match(r"(\S+?)\((\d+),(\d+)\): error TS6133: 'getAppContext' is declared but its value is never read", e)
    if not m: continue
    f = m.group(1); L = open(f).read().split('\n'); i = int(m.group(2)) - 1
    if re.fullmatch(r'import \{ getAppContext \} from "[^"]+";', L[i]): del L[i]
    else: L[i] = re.sub(r'\bgetAppContext,\s*|,\s*getAppContext\b', '', L[i], count=1)
    open(f, 'w').write('\n'.join(L)); print('unimport-get', f)
