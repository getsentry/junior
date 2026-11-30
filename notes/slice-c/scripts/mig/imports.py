import json,re,sys
def has_import(s,name):
    return re.search(r'import\s+(type\s+)?\{[^}]*\b(type\s+)?%s\b[^}]*\}\s+from'%name,s) is not None
def add_named(s,name,mod,typeonly=False):
    # merge into an existing import from mod
    m=re.search(r'import (type )?\{([^}]*)\} from "%s";'%re.escape(mod),s)
    if m:
        inner=m.group(2).rstrip().rstrip(',')
        item=('type '+name) if (typeonly and not m.group(1)) else name
        new=f'import {m.group(1) or ""}{{{inner}, {item} }} from "{mod}";'
        return s[:m.start()]+new+s[m.end():]
    line=f'import {"type " if typeonly else ""}{{ {name} }} from "{mod}";\n'
    # after last import
    ims=list(re.finditer(r'^import [\s\S]*?;\n',s,re.M))
    pos=ims[-1].end() if ims else 0
    return s[:pos]+line+s[pos:]
def remove_named(s,name):
    def fix(m):
        names=[n.strip() for n in m.group(2).split(',') if n.strip()]
        names=[n for n in names if re.sub(r'^type\s+','',n)!=name]
        if not names: return ''
        return f'import {m.group(1) or ""}{{ {", ".join(names)} }} from "{m.group(3)}";' + m.group(4)
    return re.sub(r'import (type )?\{([^}]*)\} from "([^"]+)";(\n?)',lambda m: fix(m) if re.search(r'\b%s\b'%name,m.group(2)) else m.group(0),s)
fx=json.load(open('/tmp/jr/mig/fixturefiles.json')); ni=json.load(open('/tmp/jr/mig/needsimport.json'))
for f in set(fx)|set(ni):
    s=open(f).read(); o=s
    body=re.sub(r'^import [\s\S]*?;\n','',s,flags=re.M)
    if 'AppContext' in body and not has_import(s,'AppContext'):
        s=add_named(s,'AppContext','@/app/context',typeonly=True)
    uses_gac=re.search(r'\bgetAppContext\b',body) is not None
    if uses_gac and not has_import(s,'getAppContext'):
        s=add_named(s,'getAppContext','@/app/context')
    if not uses_gac and has_import(s,'getAppContext'):
        s=remove_named(s,'getAppContext')
    if s!=o: open(f,'w').write(s)
