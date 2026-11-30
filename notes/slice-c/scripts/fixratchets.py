import sys, re, json, subprocess
sys.path.insert(0,'/tmp/jr'); import metrics
LAB=[('no-host-globals','no-host-globals'),('junior-module-mocks','junior-module-mocks'),('runtime-config-mutation','runtime-config-mutation'),('no-module-state','no-module-state'),('importers','app/context importers')]
rows=[l.split() for l in open('/tmp/jr/pre-rebase.txt') if not l.startswith('-')]
prev=subprocess.run(['git','merge-base','origin/main','jr/db-opt-in'],capture_output=True,text=True).stdout.strip()
out={}
for pr,br,_ in rows:
    a=metrics.m(prev); b=metrics.m('origin/'+br); prev='origin/'+br
    body=open(f'/tmp/jr/bodies/{pr}.md').read()
    cut=body.find('<!-- junior-request-attribution:start -->')
    if cut<0: cut=body.find('<!-- junior-session-footer:start -->')
    main=body[:cut].rstrip('\n') if cut>=0 else body.rstrip('\n')
    new=[]
    for l in main.split('\n'):
        o=l
        labs=[k for s,k in LAB if s in l]
        if labs:
            if l.startswith('No ratchet changes:'):
                for s,k in LAB:
                    l=re.sub(r'(`%s`(?: importers)?) \d+'%re.escape(s if s!='importers' else 'app/context'), lambda m:f'{m.group(1)} {a[k]}', l)
            elif len(labs)==1:
                k=labs[0]
                if re.match(r'^\|.*\|\s*\d+\s*\|\s*\d+\s*\|\s*$',l):
                    l=re.sub(r'\|\s*\d+\s*\|\s*\d+\s*\|\s*$',f'| {a[k]} | {b[k]} |',l)
                l=re.sub(r'from \d+ to \d+',f'from {a[k]} to {b[k]}',l)
                l=re.sub(r'\d+ → \d+',f'{a[k]} → {b[k]}',l)
            if l!=o: print(pr,'-',o.strip()[:150]); print(pr,'+',l.strip()[:150])
        new.append(l)
    # report changed metrics not mentioned
    for s,k in LAB:
        if a[k]!=b[k] and s not in main: print(pr,'MISSING',k,a[k],b[k])
    out[pr]='\n'.join(new)
    if out[pr]==main: del out[pr]
json.dump(out,open('/tmp/jr/newbodies.json','w'))
print('changed', sorted(out))
