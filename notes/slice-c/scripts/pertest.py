# Per-test min-of-runs comparison: tests consistently slower on #4732.
import json,glob,collections
def load(n, pat):
    d=collections.defaultdict(list)
    for f in sorted(glob.glob(pat%n)):
        for r in json.load(open(f))['testResults']:
            fn=r['name'].split('packages/junior/')[-1]
            for t in r['assertionResults']:
                d[(fn,t['fullName'])].append((t.get('duration') or 0)/1000)
    return d
import sys
pat=sys.argv[1] if len(sys.argv)>1 else '/tmp/perf/%d-*.json'
a,b=load(31,pat),load(32,pat)
rows=[]
for k in a.keys()&b.keys():
    rows.append((min(b[k])-min(a[k]),min(a[k]),min(b[k]),k))
rows.sort(reverse=True)
print('sum of min: 31=%.1f 32=%.1f'%(sum(r[1] for r in rows),sum(r[2] for r in rows)))
byfile=collections.Counter()
for r in rows: byfile[r[3][0]]+=r[0]
for f,v in byfile.most_common(12): print('%+6.2f %s'%(v,f))
print('--- tests')
for r in rows[:15]: print('%+5.2f %5.2f %5.2f %s :: %s'%(r[0],r[1],r[2],r[3][0].split('/')[-1],r[3][1][-70:]))
