import re,sys
for f in sys.argv[1:]:
    s=open(f).read(); lines=s.split("\n")
    # top-level functions
    fns=[]; cur=None
    for i,l in enumerate(lines):
        m=re.match(r'(export )?(async )?function (\w+)',l)
        if m: cur=(m.group(3), 'async' if m.group(2) else 'sync', l.strip()[:90]); fns.append([cur,0,0])
        elif re.match(r'^(describe|it|test)\(',l): cur=None; fns.append([("<"+l[:40]+">",'',''),0,0])
        if fns:
            fns[-1][1]+=l.count("getAppContext()"); fns[-1][2]+=l.count("createApp(")+l.count("installTestAppContext(")+l.count("installFreshAppContext(")
    print("==",f)
    for (n,k,sig),g,c in fns:
        if g or c: print(f"   {n} g={g} create={c}  {sig}")
