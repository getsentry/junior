#!/bin/bash
# For each branch: actual no-host-globals matches vs baseline sum, and per-file growth vs main.
cd /vercel/sandbox/repos/junior; export PATH=$PWD/node_modules/.bin:$PATH
for b in "$@"; do
  git checkout -q $b
  python3 - "$b" <<'PY'
import sys,re,json,subprocess,collections
b=sys.argv[1]; p='ast-grep/rules/no-host-globals-baseline.yml'; lines=open(p).read().split('\n')
i_ign=lines.index('ignores:'); i_base=lines.index('  baseline:'); i_rule=lines.index('rule:')
base={}
for l in lines[i_base+1:i_rule]:
    m=re.match(r'^    (\S+): (\d+)$',l)
    if m: base[m.group(1)]=int(m.group(2))
open('/tmp/jr/r.yml','w').write('\n'.join(lines[:i_ign]+lines[i_rule:]))
out=subprocess.run(['ast-grep','scan','--rule','/tmp/jr/r.yml','--json=compact','packages/junior/src'],capture_output=True,text=True).stdout
c=collections.Counter(m['file'] for m in json.loads(out or '[]'))
diff={f:(base.get(f,0),c.get(f,0)) for f in set(base)|set(c) if base.get(f,0)!=c.get(f,0)}
print(b, 'base',sum(base.values()),'actual',sum(c.values()), 'mismatch', diff if len(diff)<6 else len(diff))
PY
done
