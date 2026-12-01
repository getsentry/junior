# Print each conflict hunk of the given files with line numbers.
import sys
for p in sys.argv[1:]:
    L=open(p).read().split('\n'); i=0
    while i<len(L):
        if L[i].startswith('<<<<<<<'):
            j=i
            while not L[j].startswith('>>>>>>>'): j+=1
            print(f'=== {p}:{i+1}-{j+1}')
            for k in range(max(0,i-3),min(len(L),j+3)): print(f'{k+1:5} {L[k]}')
            i=j
        i+=1
