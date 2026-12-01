# Auto-resolve diff3 conflict hunks where "theirs" (the stack commit) only
# inserts an app argument into calls that "ours" (main) also changed.
# Check: theirs minus the inserted args equals base (whitespace-insensitive).
# Then apply the same insertions to ours. Prints hunks it leaves alone.
import re, sys, difflib
TOK = re.compile(r'/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|`(?:\\.|[^`\\])*`|[A-Za-z_$][\w$]*|\d[\w.]*|\.\.\.|\?\.|\?\?=?|=>|[=!]==?|<=|>=|&&|\|\||\+\+|--|\*\*|\S', re.S)
def toks(t): return TOK.findall(t)
def join(ts): return ''.join(('\n' if t.startswith('/*') or t.startswith('//') else '') + t + ('\n' if t.startswith('//') or t.startswith('/*') else ' ') for t in ts)
def tokmerge(base, ours, theirs):
    # Token-level 3-way merge: apply both sides' edits when they do not overlap.
    b, o, t = toks(base), toks(ours), toks(theirs)
    if len(b) > int(__import__("os").environ.get("TOKMAX", "80")): return None
    def edits(x):
        return [(i1, i2, x[j1:j2]) for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, b, x, autojunk=False).get_opcodes() if tag != 'equal']
    eo, et = edits(o), edits(t)
    for a1, a2, _ in eo:
        for c1, c2, _ in et:
            if a1 < c2 and c1 < a2 or (a1 == a2 == c1 == c2) or (a1 == a2 and c1 < a1 < c2) or (c1 == c2 and a1 < c1 < a2): return None
    out = list(b)
    for i1, i2, rep in sorted(eo + et, key=lambda e: (e[0], e[1]), reverse=True):
        out[i1:i2] = rep
    return join(out)
ARG = r'(getAppContext\(\)|app|context\.app|deps\.app|options\.app|args\.app|input\.app|ctx\.app|this\.app|testApp|fixture\.app)'
def unapp(t):
    t = re.sub(r'\bapp\s*:\s*(?:Pick<[^<>]*>|AppContext)\s*,?', '', t)
    t = re.sub(r'\((\s*)app\s*,\s*', r'(\1', t)
    return re.sub(r'\((\s*)app\s*\)', r'(\1)', t)
def norm(t):
    t = re.sub(r'\s+', '', t)
    return t.replace(',)', ')').replace(',}', '}').replace(',]', ']')
def strip_args(t):
    found = []
    def rep(m):
        found.append((m.group(1), m.group(2))); return m.group(1) + '('
    out = re.sub(r'([A-Za-z_$][\w$]*)\(\s*' + ARG + r'\s*(?:,\s*|(?=\)))', rep, t)
    return norm(out), found
total = left = 0
for p in sys.argv[1:]:
    L = open(p).read().split('\n'); out = []; i = 0; changed = False
    while i < len(L):
        if L[i].startswith('<<<<<<<'):
            j = i; b = m = None
            while not L[j].startswith('>>>>>>>'):
                if L[j].startswith('|||||||') and b is None: b = j
                if L[j].startswith('=======') and m is None: m = j
                j += 1
            total += 1
            if b is None:
                out += L[i:j+1]; i = j + 1; left += 1; continue
            ours = L[i+1:b]; base = L[b+1:m]; theirs = L[m+1:j]
            stripped, found = strip_args('\n'.join(theirs))
            if found and stripped == norm('\n'.join(base)):
                text = '\n'.join(ours)
                for fn, arg in set(found):
                    text = re.sub(r'(?<![\w$.])' + re.escape(fn) + r'\((?!\s*' + re.escape(arg) + r'\s*,)', fn + '(' + arg + ', ', text)
                out += text.split('\n'); changed = True
            elif not ''.join(base).strip() and theirs and all(re.match(r'\s*app: ', l) for l in theirs):
                out += theirs + ours; changed = True
            elif not ''.join(base).strip() and all(re.match(r'\s*(import |} from |\s*\w+,$|$)', l) for l in ours + theirs):
                out += ours + theirs; changed = True
            elif norm('\n'.join(theirs)) == norm('\n'.join(base)):
                out += ours; changed = True
            elif norm('\n'.join(ours)) == norm('\n'.join(base)):
                out += theirs; changed = True
            elif norm(unapp('\n'.join(ours))) == norm(unapp('\n'.join(base))) and norm('\n'.join(ours)) != norm('\n'.join(base)):
                # Ours only dropped app params or args from base: take theirs.
                out += theirs; changed = True; print(f'APP-THEIRS {p}:{i+1}')
            elif not ''.join(ours).strip() and base and theirs and all(re.match(r'\s*app: ', l) for l in base + theirs):
                # Ours dropped an app param that the next commit widens: it needs it again.
                out += theirs; changed = True; print(f'APP-RESTORE {p}:{i+1}')
            elif not ''.join(ours).strip() and len(norm('\n'.join(base))) > 0 and difflib.SequenceMatcher(None, norm('\n'.join(base)), norm('\n'.join(theirs))).ratio() > 0.9:
                changed = True; print(f'DELETE-WINS {p}:{i+1}')
            elif (merged := tokmerge('\n'.join(base), '\n'.join(ours), '\n'.join(theirs))) is not None:
                out += [merged]; changed = True; print(f'TOKMERGE {p}:{i+1}')
            else:
                out += L[i:j+1]; left += 1
                print(f'LEFT {p}:{i+1}')
            i = j + 1; continue
        out.append(L[i]); i += 1
    if changed: open(p, 'w').write('\n'.join(out))
print(f'hunks {total}, left {left}')
