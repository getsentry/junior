# Self time by function and by file from a .cpuprofile.
import json,sys,glob,collections
for d in sys.argv[1:]:
    f=glob.glob(d+'/*.cpuprofile')[0]; p=json.load(open(f))
    nodes={n['id']:n for n in p['nodes']}
    dt=collections.Counter()
    for s,t in zip(p['samples'],p['timeDeltas']): dt[s]+=t
    byfn=collections.Counter(); byfile=collections.Counter()
    for i,t in dt.items():
        cf=nodes[i]['callFrame']; u=cf['url'].split('/node_modules/')[-1].split('packages/junior/')[-1]
        byfn[(cf['functionName'] or '(anon)')+' '+u+':'+str(cf['lineNumber'])]+=t
        key=u.split('/')[0] if 'node_modules' in cf['url'] or not u else u
        byfile[key]+=t
    tot=sum(dt.values())/1e6
    print('==',d,'total %.1fs'%tot,'idle %.1fs'%(sum(t for i,t in dt.items() if nodes[i]['callFrame']['functionName'] in ('(idle)',))/1e6))
    for k,v in byfile.most_common(10): print('  %6.2fs %s'%(v/1e6,k[:90]))
