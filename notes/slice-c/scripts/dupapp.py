# Resolve a hunk where main dropped the app arg before `<app>.sql.db()` and
# theirs only renamed the app: take theirs without the duplicate app arg.
import os, re, sys
H = re.compile(r'^<<<<<<< [^\n]*\n(.*?)^\|\|\|\|\|\|\| [^\n]*\n(.*?)^=======\n(.*?)^>>>>>>> [^\n]*\n', re.S | re.M)
LINE = re.compile(r'^(\s*)([\w.]+(?:\(\))?),\n\s*\2\.sql\.db\(\)', re.M)
DUP = re.compile(r'\(\s*([\w.]+(?:\(\))?),\s*\1\.sql\.db\(\)')
for p in sys.argv[1:]:
    if not os.path.isfile(p): continue
    s = open(p).read(); n = 0
    def fix(m):
        global n
        ours, base, theirs = m.groups(); t2 = DUP.sub(r'(\1.sql.db()', theirs)
        t2 = LINE.sub(r'\1\2.sql.db()', t2)
        if t2 != theirs and not DUP.search(ours): n += 1; return t2
        return m.group(0)
    s = H.sub(fix, s); open(p, 'w').write(s); print(p, 'dupapp', n)
