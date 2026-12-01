import os
# For hunks where ours = base minus a leading app arg, take theirs minus that arg.
import sys, re
def norm(ls): return ''.join(''.join(ls).split())
APP = re.compile(r'(getAppContext\(\)|testApp\(\)|app|fixture\.app|context\.app),\s*')
for p in sys.argv[1:]:
    if not os.path.isfile(p): continue
    L = open(p).read().split('\n'); out = []; i = 0; n = done = 0
    while i < len(L):
        if L[i].startswith('<<<<<<<'):
            n += 1; j = i; b = m = None
            while not L[j].startswith('>>>>>>>'):
                if L[j].startswith('|||||||') and b is None: b = j
                if L[j].startswith('=======') and m is None: m = j
                j += 1
            ours, base, theirs = L[i+1:b], L[b+1:m], L[m+1:j]
            nb = norm(base); no = norm(ours)
            # base with the app arg dropped from each call that ours dropped
            cand = re.sub(r'\((getAppContext\(\)|testApp\(\)|app|fixture\.app),', '(', nb)
            if b is not None and (cand == no or cand.startswith(no) and len(no) > 0.6*len(cand)):
                t = '\n'.join(theirs)
                t2 = re.sub(r'\(\n(\s*)(getAppContext\(\)|testApp\(\)|app|fixture\.app),\n', r'(\n', t)
                t2 = re.sub(r'\((getAppContext\(\)|testApp\(\)|app|fixture\.app), ', '(', t2) if t2 == t else t2
                out += t2.split('\n'); done += 1
            else: out += L[i:j+1]
            i = j + 1; continue
        out.append(L[i]); i += 1
    open(p, 'w').write('\n'.join(out)); print(p, 'hunks', n, 'dropapp', done)
