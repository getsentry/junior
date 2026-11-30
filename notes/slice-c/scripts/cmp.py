# Compare per-file durations between #4731 (31) and #4732 (32) vitest JSON runs.
import json,glob,statistics as st,collections
def load(n):
    d=collections.defaultdict(list)
    for f in sorted(glob.glob(f'/tmp/perf/{n}-*.json')):
        for r in json.load(open(f))['testResults']:
            d[r['name'].split('packages/junior/')[-1]].append((r['endTime']-r['startTime'])/1000)
    return d
a,b=load(31),load(32)
rows=[]
for k in a.keys()&b.keys():
    ma,mb=st.median(a[k]),st.median(b[k]); rows.append((mb-ma,ma,mb,k))
rows.sort(reverse=True)
print('sum31=%.1f sum32=%.1f'%(sum(r[1] for r in rows),sum(r[2] for r in rows)))
for r in rows[:15]: print('%+6.2f %6.2f %6.2f %s'%r)
print('...'); 
for r in rows[-5:]: print('%+6.2f %6.2f %6.2f %s'%r)
