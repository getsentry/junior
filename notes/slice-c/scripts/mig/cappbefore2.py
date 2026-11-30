# A describe whose beforeEach runs createApp (after any other statements):
# hold that app in a describe `let app`. File-level helpers that read
# testApp() take the app first; calls inside such describes pass `app`.
# usage: cappbefore2.py <file>...
import re,sys,subprocess
def block_end(s,j):
    d=1
    while d:
        c=s[j]; d+=(c in '([{')-(c in ')]}'); j+=1
    return j
for p in sys.argv[1:]:
    s=open(p).read()
    # helpers that read testApp()
    hs=[]
    for m in re.finditer(r'\n(?:export )?(?:async )?function (\w+)\(',s):
        j=s.index('{',m.end()); e=block_end(s,j+1)
        if 'testApp()' in s[j:e]: hs.append(m.group(1))
    for m in re.finditer(r'\nconst (\w+) = (?:async )?\([^)]*\)(?:: [^=]+)? =>',s):
        k=s.find('\n\n',m.end()); 
        if 'testApp()' in s[m.end():k if k>0 else len(s)]: hs.append(m.group(1))
    if hs: subprocess.run(['node','/tmp/jr/mig/helperize.cjs',p]+hs,check=True,stdout=subprocess.DEVNULL)
    s=open(p).read()
    # describes with a createApp beforeEach
    spans=[]
    for m in re.finditer(r'\n(\s*)beforeEach\(async \(\) => \{',s):
        j=m.end(); e=block_end(s,j)
        b=s[j:e]
        cm=re.search(r'\n(\s*)await createApp\(',b)
        if not cm: continue
        ind=m.group(1)
        # enclosing describe
        d=s.rfind('\n'+ind[:-2]+'describe(',0,m.start()) if len(ind)>=2 else -1
        dend=block_end(s,s.index('{',d)+1) if d>=0 else len(s)
        spans.append((d,dend,m.start(),j+cm.start(),ind,cm.group(1)))
    for d,dend,bstart,cpos,ind,cind in sorted(spans,reverse=True):
        seg=s[d:dend]
        off=lambda x:x-d
        # assign the created app
        c0=off(cpos)
        seg=seg[:c0]+re.sub(r'^\n(\s*)await createApp\(',r'\n\1({ context: app } = await createApp(',seg[c0:],1)
        # close the extra paren at the end of that createApp call
        k=seg.index('await createApp(',c0)+len('await createApp('); e=block_end(seg,k)
        seg=seg[:e]+')'+seg[e:]
        b0=off(bstart)
        seg=seg[:b0]+'\n'+ind+'let app: AppContext;\n'+seg[b0:]
        seg=seg.replace('testApp()','app')
        for h in hs:
            seg=re.sub(r'(?<![\w.])%s\((?!app\b)'%re.escape(h),lambda m:m.group(0)+'app, ',seg)
            seg=seg.replace('%s(app, )'%h,'%s(app)'%h)
        s=s[:d]+seg+s[dend:]
    # remaining calls outside the describes
    for h in hs:
        s=re.sub(r'(?<![\w.])(?<!function )%s\((?!app\b)(?!testApp\(\))'%re.escape(h),lambda m:m.group(0)+'testApp(), ',s)
        s=s.replace('%s(testApp(), )'%h,'%s(testApp())'%h)
    if 'import type { AppContext }' not in s and 'type AppContext' not in s:
        s=s.replace('\nimport ','\nimport type { AppContext } from "@/app/context";\nimport ',1) if not s.startswith('import') else 'import type { AppContext } from "@/app/context";\n'+s
    open(p,'w').write(s); print(p,len(spans),hs)
