import sys, json, subprocess, re
def show(c, p):
    r = subprocess.run(['git','show',f'{c}:{p}'],capture_output=True,text=True)
    return r.stdout if r.returncode==0 else None
def ysum(t):
    if t is None: return 0
    s=t.split('\n'); 
    try: i=s.index('  baseline:')
    except ValueError: return 0
    tot=0
    for l in s[i+1:]:
        m=re.match(r'^    \S+: (\d+)$',l)
        if m: tot+=int(m.group(1))
        elif l.strip()=='' : continue
        else: break
    return tot
def jsum(t,k):
    if t is None: return 0
    d=json.loads(t).get(k,{})
    return sum(v if isinstance(v,int) else (len(v) if hasattr(v,'__len__') else 1) for v in d.values())
def m(c):
    ta=show(c,'scripts/test-architecture-baseline.json')
    imp=show(c,'packages/junior/scripts/app-context-importers-baseline.json')
    return {'no-host-globals':ysum(show(c,'ast-grep/rules/no-host-globals-baseline.yml')),
            'junior-module-mocks':jsum(ta,'junior-module-mocks'),
            'runtime-config-mutation':jsum(ta,'runtime-config-mutation'),
            'no-module-state':ysum(show(c,'ast-grep/rules/no-module-state-baseline.yml')),
            'app/context importers':len(json.loads(imp)) if imp else 0}
if __name__=='__main__':
    for c in sys.argv[1:]: print(c, json.dumps(m(c)))
