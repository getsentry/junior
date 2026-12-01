# For each tsc "Property 'K' is missing in type 'Pick<AppContext, ...>'" error
# in src, add K to the nearest app Pick declared above the error line.
import re, sys, collections
errs = [l for l in open(sys.argv[1]).read().splitlines() if l.startswith('src/')]
by = collections.defaultdict(list)
for e in errs:
    m = re.match(r"(\S+?)\((\d+),\d+\): error TS2741: Property '(\w+)' is missing in type 'Pick<AppContext,", e)
    if m: by[m.group(1)].append((int(m.group(2)), m.group(3)))
PICK = re.compile(r'\bapp\??\s*:\s*Pick<\s*AppContext,\s*([^>]*?)\s*>', re.S)
for f, items in by.items():
    s = open(f).read()
    for ln, key in sorted(items, reverse=True):
        off = sum(len(l) + 1 for l in s.split('\n')[:ln-1])
        ms = [m for m in PICK.finditer(s) if m.start() < off]
        if not ms: print('none', f, ln); continue
        m = ms[-1]; keys = set(re.findall(r'"(\w+)"', m.group(1)))
        if key in keys: print('has', f, ln, key); continue
        keys.add(key)
        new = 'app: Pick<AppContext, ' + ' | '.join(f'"{k}"' for k in sorted(keys)) + '>'
        q = s[m.start():m.end()]; pre = q[:q.index('app')]
        s = s[:m.start()] + pre + new + s[m.end():]
        print('add', f, ln, key)
    open(f, 'w').write(s)
