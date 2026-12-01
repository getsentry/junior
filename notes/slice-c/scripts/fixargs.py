# For tsc "Expected N arguments, but got N-1" errors at a call whose callee the
# stack commit (sys.argv[1]) passes an app to: insert the same first argument.
import re, subprocess, sys, collections
commit = sys.argv[1]; errs = open(sys.argv[2]).read().splitlines()
byfile = collections.defaultdict(list)
for e in errs:
    m2 = re.match(r"(\S+?)\((\d+),(\d+)\): error TS2345: Argument of type '(Pick<AppContext|AppContext)", e)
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
            mm = re.compile(r'\(\s*(getAppContext\(\)|app|[\w.]+\.app|\{\s*\.\.\.getAppContext\(\)[^}]*\})\s*(,\s*|(?=\)))').match(text, k)
            if k < 0 or not mm: print('skip-drop', f, ln); continue
            text = text[:k+1] + text[mm.end():]
            L = text.split('\n'); print('drop', f, ln); continue
        if not m: print('skip', f, ln); continue
        fn = m.group(1).split('.')[-1]
        a = re.search(re.escape(fn) + r'\(\s*(getAppContext\(\)|app|[\w.]+\.app)\s*,', theirs)
        arg = a.group(1) if a else 'getAppContext()'
        L[ln-1] = line[:col-1] + line[col-1:].replace(m.group(0), m.group(0) + arg + ', ', 1)
        print(f, ln, fn, arg)
    text = '\n'.join(l for l in L if l is not None)
    if 'getAppContext()' in text and 'from "@/app/context"' not in text:
        text = 'import { getAppContext } from "@/app/context";\n' + text
    open(f,'w').write(text)
