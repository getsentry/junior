# On "Pick<AppContext, A>" not assignable to "Pick<AppContext, B>", widen the
# app param of the function that holds the call to A | B. The formatter
# rewraps the type afterwards.
import re, sys, collections
CTX = r'(?:AppContext|EngineContext)'
errs = open(sys.argv[1]).read().splitlines(); byfile = collections.defaultdict(list)
for e in errs:
    m = re.match(r"(\S+?)\((\d+),(\d+)\): error TS2\d+: .*'Pick<" + CTX + r", ([^>]*)>'.*'Pick<" + CTX + r", ([^>]*)>'", e)
    if m: byfile[m.group(1)].append((int(m.group(2)), set(re.findall(r'"(\w+)"', m.group(4))) | set(re.findall(r'"(\w+)"', m.group(5)))))
FN = re.compile(r'function\*?\s+[A-Za-z_$][\w$]*\s*(?:<[^()]*>)?\s*\(\s*(?:app|ctx|deps)\s*:\s*Pick<\s*' + CTX + r',\s*([^>]*?)\s*>')
PROP = re.compile(r'\bapp\??\s*:\s*Pick<\s*AppContext,\s*([^>]*?)\s*>')
for f, items in byfile.items():
    text = open(f).read()
    for ln, keys in sorted(items, reverse=True):
        off = sum(len(l) + 1 for l in text.split('\n')[:ln-1])
        ds = list(FN.finditer(text[:off])) or list(PROP.finditer(text[:off]))
        if not ds: print('skip-widen', f, ln); continue
        d = ds[-1]; have = set(re.findall(r'"(\w+)"', d.group(1)))
        new = ' | '.join(f'"{k}"' for k in sorted(have | keys))
        text = text[:d.start(1)] + new + text[d.end(1):]; print('widen', f, ln, new)
    open(f, 'w').write(text)
