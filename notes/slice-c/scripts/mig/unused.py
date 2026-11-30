# Remove import names that tsc reports unused (TS6133 / TS6192 / TS6196).
import re,sys,collections
log=open(sys.argv[1]).read().splitlines(); only=sys.argv[2:]
by=collections.defaultdict(set); whole=collections.defaultdict(set)
for l in log:
    m=re.match(r"(.+?)\((\d+),\d+\): error TS(6133|6196): '(\w+)' is declared but",l)
    if m and (not only or m.group(1) in only): by[m.group(1)].add(m.group(4))
    m=re.match(r"(.+?)\((\d+),\d+\): error TS6192: All imports",l)
    if m and (not only or m.group(1) in only): whole[m.group(1)].add(int(m.group(2)))
for f in set(by)|set(whole):
    s=open(f).read()
    def fix(m):
        names=[n.strip() for n in m.group(2).split(',') if n.strip()]
        keep=[n for n in names if re.sub(r'^type\s+','',n).split(' as ')[-1] not in by[f]]
        if len(keep)==len(names): return m.group(0)
        if not keep: return ''
        return f'import {m.group(1) or ""}{{ {", ".join(keep)} }} from "{m.group(3)}";\n'
    s=re.sub(r'import (type )?\{([^}]*)\} from "([^"]+)";\n',fix,s)
    open(f,'w').write(s)
    print(f, sorted(by[f]))
