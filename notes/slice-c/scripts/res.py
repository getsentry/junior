# Resolve conflict hunks: res.py <file> <n>=<ours|theirs|both|text-file> ...
# Hunks are numbered from 1 in file order. A value of "@path" uses that file's text.
import sys
p=sys.argv[1]; spec={}
for a in sys.argv[2:]:
    k,v=a.split('=',1); spec[int(k)]=v
L=open(p).read().split('\n'); out=[]; i=0; n=0
while i<len(L):
    if L[i].startswith('<<<<<<<'):
        n+=1; j=i; m=None; b=None
        while not L[j].startswith('>>>>>>>'):
            if L[j].startswith('|||||||') and b is None: b=j
            if L[j].startswith('=======') and m is None: m=j
            j+=1
        ours=L[i+1:b if b is not None else m]; theirs=L[m+1:j]; v=spec.get(n)
        if v=='ours': out+=ours
        elif v=='theirs': out+=theirs
        elif v=='both': out+=ours+theirs
        elif v and v.startswith('@'): out+=open(v[1:]).read().rstrip('\n').split('\n')
        else: out+=L[i:j+1]
        i=j+1; continue
    out.append(L[i]); i+=1
open(p,'w').write('\n'.join(out))
left=sum(1 for l in out if l.startswith('<<<<<<<'))
print(p,'hunks',n,'left',left)
