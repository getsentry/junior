# Does #4732's extra time grow over the run (leak/GC) or is it flat (contention)?
import json,glob,collections,statistics as st
def files(f):
    rs=json.load(open(f))['testResults']
    t0=min(r['startTime'] for r in rs)
    return {r['name'].split('packages/junior/')[-1]:((r['startTime']-t0)/1000,(r['endTime']-r['startTime'])/1000) for r in rs}
for i in (1,2):
    a,b=files(f'/tmp/perf/31-{i}.json'),files(f'/tmp/perf/32-{i}.json')
    buckets=collections.defaultdict(lambda:[0,0])
    for k in a.keys()&b.keys():
        q=int(b[k][0]//100)
        buckets[q][0]+=a[k][1]; buckets[q][1]+=b[k][1]
    print('pair',i,' '.join('%ds:%.0f/%.0f'%(q*100,*buckets[q]) for q in sorted(buckets)))
