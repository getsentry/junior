# Per-file durations from CI A/B logs (test / junior integration), #4731 vs #4732.
import re,glob,collections,statistics as st
pat=re.compile(r'[✓❯×] +integration +(tests/\S+) \((\d+) tests?[^)]*\) (\d+)ms')
dur=re.compile(r'Duration +([\d.]+)s .*tests ([\d.]+)s')
data={31:collections.defaultdict(list),32:collections.defaultdict(list)}; tot={31:[],32:[]}
for f in glob.glob('/tmp/perf/ci/log-*.txt'):
    n=int(f.split('-')[1]); a=int(f.split('-')[2].split('.')[0])
    s=re.sub(r'\x1b\[[0-9;]*m','',open(f,errors='replace').read())
    for m in pat.finditer(s): data[n][m.group(1)].append(int(m.group(3))/1000)
    d=dur.search(s)
    if d: tot[n].append((a,float(d.group(1)),float(d.group(2))))
for n in (31,32):
    t=sorted(tot[n]); print(n,'runs',len(t),'wall median %.0f'%st.median(x[1] for x in t),'tests-sum median %.0f'%st.median(x[2] for x in t), [int(x[1]) for x in t])
a,b=data[31],data[32]
rows=[(st.median(b[k])-st.median(a[k]),min(b[k])-min(a[k]),st.median(a[k]),st.median(b[k]),k) for k in a.keys()&b.keys()]
print('sum medians 31=%.0f 32=%.0f ; sum mins 31=%.0f 32=%.0f'%(sum(r[2] for r in rows),sum(r[3] for r in rows),sum(min(a[k]) for k in a.keys()&b.keys()),sum(min(b[k]) for k in a.keys()&b.keys())))
rows.sort(reverse=True)
for r in rows[:20]: print('med%+6.2f min%+6.2f %6.2f %6.2f %s'%r)
