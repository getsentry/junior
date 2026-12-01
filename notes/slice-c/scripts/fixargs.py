# For tsc "Expected N arguments, but got N-1" errors at a call whose callee the
# stack commit (sys.argv[1]) passes an app to: insert the same first argument.
import re, subprocess, sys, collections
commit = sys.argv[1]; errs = open(sys.argv[2]).read().splitlines()
byfile = collections.defaultdict(list)
import subprocess, functools
@functools.lru_cache(None)
def callee_takes_app(name):
    out = subprocess.run(['git', 'grep', '-h', '-A3', '-E', r'function\*? ' + name + r'\b|(const|let) ' + name + r' = (async )?\(', '--', 'src', 'tests'], capture_output=True, text=True).stdout
    return re.search(r'(function\*? ' + re.escape(name) + r'|' + re.escape(name) + r' = (async )?)\s*(<[^()]*>)?\s*\(\s*app\b', out) is not None

import os as _os
def noget(arg, f):
    # With NO_GETTER=1 (after the getter's delete), never insert getAppContext():
    # src threads `app`, and a test reads its own test app.
    if _os.environ.get('NO_GETTER') != '1' or arg != 'getAppContext()': return arg
    return 'testApp()' if f.startswith('tests/') else 'app'

for e in errs:
    m3 = re.match(r"(\S+?)\((\d+),(\d+)\): error TS(?:2345: Argument of type .* is not assignable to parameter of type|2739: Type .* is missing the following properties from type) '(Pick<AppContext|AppContext)", e)
    if m3 and not re.search(r"(Argument of type|Type) '(Pick<AppContext|AppContext)", e):
        byfile[m3.group(1)].append((int(m3.group(2)), int(m3.group(3)), 'insert')); continue
    m2 = re.match(r"(\S+?)\((\d+),(\d+)\): error TS(?:2345: Argument of type '|2739: Type '|2741: Property )(Pick<AppContext|AppContext|'run' is missing)", e)
    if m2:
        byfile[m2.group(1)].append((int(m2.group(2)), int(m2.group(3)) + 1, True)); continue
    m = re.match(r'(\S+?)\((\d+),(\d+)\): error TS2554: Expected ([\d-]+) arguments, but got (\d+)', e)
    if m:
        exp = int(m.group(4).split('-')[-1]); got = int(m.group(5))
        byfile[m.group(1)].append((int(m.group(2)), int(m.group(3)), got > exp))
for f, locs in byfile.items():
    try: theirs = subprocess.run(['git','show',f'{commit}:packages/junior/{f}'],capture_output=True,text=True,check=True).stdout
    except subprocess.CalledProcessError: theirs = ''
    L = open(f).read().split('\n')
    for ln, col, drop in sorted(locs, reverse=True):
        line = L[ln-1]; m = re.match(r'([\w$.]+)\(', line[col-1:])
        if drop == 'insert':
            text = '\n'.join(l if l is not None else '' for l in L)
            off = sum(len(l if l is not None else '') + 1 for l in L[:ln-1]) + col - 1
            depth = 0; k = min(off, len(text)) - 1
            while k >= 0:
                ch = text[k]
                if ch in ')]}': depth += 1
                elif ch in '([{':
                    if depth == 0: break
                    depth -= 1
                k -= 1
            cm = re.search(r'([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*$', text[max(0, k-200):k])
            if k < 0 or not cm: print('skip-insert', f, ln); continue
            if not callee_takes_app(cm.group(1)): print('skip-insert-callee', f, ln, cm.group(1)); continue
            if re.match(r'\s*(app|context|getAppContext\(\)|testApp\(\)|[\w.]+\.app)\s*[,)]', text[k+1:]): print('skip-insert-has-app', f, ln); continue
            a = re.search(re.escape(cm.group(1)) + r'\(\s*(getAppContext\(\)|testApp\(\)|app|context|[\w.]+\.app)\s*,', theirs)
            arg = noget(a.group(1) if a else 'app', f)
            text = text[:k+1] + arg + ', ' + text[k+1:]
            L = text.split('\n'); print('insert', f, ln, cm.group(1), arg); continue
        if drop:
            # Too many args: the callee no longer takes the app. TS flags the
            # excess args, so find the call's "(" before them and drop the app
            # that follows it.
            text = '\n'.join(l if l is not None else '' for l in L)
            off = sum(len(l if l is not None else '') + 1 for l in L[:ln-1]) + col - 1
            depth = 0; k = min(off, len(text)) - 1
            while k >= 0:
                ch = text[k]
                if ch in ')]}': depth += 1
                elif ch in '([{':
                    if depth == 0: break
                    depth -= 1
                k -= 1
            mm = re.compile(r'\(\s*(getAppContext\(\)|testApp\(\)|app|[\w.]+\.app|\{\s*\.\.\.getAppContext\(\)[^}]*\})\s*(,\s*|(?=\)))').match(text, k)
            if k < 0 or not mm: print('skip-drop', f, ln); continue
            # Drop only when the callee's definition no longer starts with app.
            cm = re.search(r'([A-Za-z_$][\w$]*)\s*(?:<[^()]*>)?\s*$', text[max(0, k-200):k])
            if cm and callee_takes_app(cm.group(1)): print('keep-callee', f, ln, cm.group(1)); continue
            text = text[:k+1] + text[mm.end():]
            L = text.split('\n'); print('drop', f, ln); continue
        if not m: print('skip', f, ln); continue
        fn = m.group(1).split('.')[-1]
        a = re.search(re.escape(fn) + r'\(\s*(getAppContext\(\)|testApp\(\)|app|context|[\w.]+\.app)\s*,', theirs)
        arg = noget(a.group(1) if a else 'getAppContext()', f)
        L[ln-1] = line[:col-1] + line[col-1:].replace(m.group(0), m.group(0) + arg + ', ', 1)
        print(f, ln, fn, arg)
    text = '\n'.join(l for l in L if l is not None)
    if _os.environ.get('NO_GETTER') != '1' and 'getAppContext()' in text and not re.search(r'import \{[^}]*\bgetAppContext\b[^}]*\} from "@/app/context"', text):
        text = 'import { getAppContext } from "@/app/context";\n' + text
    open(f,'w').write(text)
