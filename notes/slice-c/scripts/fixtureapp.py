# Insert getAppContext() as the first argument of calls to test fixtures
# that now take the app first, at each tsc error inside such a call.
import os, re, sys, json, collections
G = 'testApp()' if os.environ.get('NO_GETTER') == '1' else 'getAppContext()'
names = set(json.load(open('/tmp/jr/appfix.json')))
errs = open(sys.argv[1]).read().splitlines(); by = collections.defaultdict(set)
for e in errs:
    m = re.match(r'(tests/\S+?)\((\d+),(\d+)\): error TS(2353|2554|2345|2740|2741|2739|7006|2559)', e)
    if m: by[m.group(1)].add((int(m.group(2)), int(m.group(3))))
# getAppContext() where tsc names an app in scope reads that app, and a call
# that main changed to take only the database drops its duplicate app arg.
fixes = collections.defaultdict(list)
for e in errs:
    m = re.match(r"(tests/\S+?)\((\d+),(\d+)\): error TS2552: Cannot find name 'getAppContext'\. Did you mean '(appContext|app|context)'", e)
    if m: fixes[m.group(1)].append(('name', int(m.group(2)), int(m.group(3)), m.group(4)))
    m = re.match(r"(tests/\S+?)\((\d+),(\d+)\): error TS2554: Expected \d+ arguments, but got \d+", e)
    if m: fixes[m.group(1)].append(('dup', int(m.group(2)), int(m.group(3)), None))
for f, items in fixes.items():
    lines = open(f).read().split('\n')
    for kind, ln, col, name in sorted(items, key=lambda x: (x[1], x[2]), reverse=True):
        l = lines[ln-1]
        if kind == 'name' and l[col-1:col+14] == 'getAppContext()': lines[ln-1] = l[:col-1] + name + l[col+14:]
        if kind == 'dup': lines[ln-1] = re.sub(r'\(([\w.]+(?:\(\))?), \1\.sql\.db\(\)', r'(\1.sql.db()', l)
    open(f, 'w').write('\n'.join(lines))
# A test that reads its app from useAppContext() uses testApp().
for f in {m.group(1) for m in (re.match(r"(tests/\S+?)\(\d+,\d+\): error TS2552: Cannot find name 'getAppContext'\. Did you mean 'useAppContext'", e) for e in errs) if m}:
    t = open(f).read()
    if re.search(r'const testApp = useAppContext\(', t): open(f, 'w').write(re.sub(r'\bgetAppContext\(\)', 'testApp()', t))
# In a test, an unbound `app` is the installed app.
unbound = collections.defaultdict(set)
for e in errs:
    m = re.match(r"(tests/\S+?)\((\d+),(\d+)\): error TS2304: Cannot find name 'app'", e)
    if m: unbound[m.group(1)].add((int(m.group(2)), int(m.group(3))))
for f, pos in unbound.items():
    lines = open(f).read().split('\n')
    for ln, col in sorted(pos, reverse=True):
        l = lines[ln-1]
        if l[col-1:col+2] == 'app': lines[ln-1] = l[:col-1] + G + l[col+2:]
    open(f, 'w').write('\n'.join(lines)); by.setdefault(f, set())
for f, pos in by.items():
    text = open(f).read(); lines = text.split('\n'); offs = []
    for ln, col in pos: offs.append(sum(len(l) + 1 for l in lines[:ln-1]) + col - 1)
    done = set()
    for off in sorted(offs, reverse=True):
        depth = 0; k = off
        while k > 0:
            c = text[k-1]
            if c in ')]}': depth += 1
            elif c in '([{':
                if depth == 0 and c == '(':
                    m = re.search(r'([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?$', text[:k-1])
                    if m and m.group(1) in names: break
                if depth > 0: depth -= 1
            k -= 1
        if k <= 0 or k in done: continue
        if re.match(r'\s*(getAppContext\(\)|app|fixture\.app|harness\.app)\s*[,)]', text[k:]): continue
        text = text[:k] + G + ', ' + text[k:]; done.add(k); print('insert', f, m.group(1))
    if G == 'getAppContext()' and 'getAppContext()' in text and not re.search(r'import \{[^}]*\bgetAppContext\b[^}]*\} from "@/app/context"', text):
        text = 'import { getAppContext } from "@/app/context";\n' + text
    open(f, 'w').write(text)
