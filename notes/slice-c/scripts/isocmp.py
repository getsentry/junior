import json,glob,collections
d={31:collections.defaultdict(list),32:collections.defaultdict(list)}
for f in glob.glob('/tmp/perf/iso-*.json'):
    n=int(f.split('-')[1])
    for r in json.load(open(f))['testResults']:
        d[n][r['name'].split('/')[-1]].append(round((r['endTime']-r['startTime'])/1000,2))
for k in sorted(d[31]): print('%-40s 31=%s 32=%s'%(k,sorted(d[31][k]),sorted(d[32].get(k,[]))))
