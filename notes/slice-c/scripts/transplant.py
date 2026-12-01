# Replay theirs' line edits (base -> theirs) onto ours for each conflict hunk.
# A hunk resolves only when every replaced or deleted base line is found once
# in ours (whitespace-insensitive). Prints a diff of each resolved hunk.
import sys, difflib
def norm(l): return ''.join(l.split())
def replay(base, ours, theirs):
    out = list(ours); nb = [norm(l) for l in base]
    sm = difflib.SequenceMatcher(None, nb, [norm(l) for l in theirs], autojunk=False)
    edits = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal': continue
        if tag == 'insert':
            # anchor: the base line before the insert
            if i1 == 0: return None
            edits.append(('after', base[i1-1], theirs[j1:j2])); continue
        edits.append(('replace', base[i1:i2], theirs[j1:j2]))
    for kind, a, b in edits:
        no = [norm(l) for l in out]
        if kind == 'after':
            hits = [k for k, l in enumerate(no) if l == norm(a)]
            if len(hits) != 1: return None
            out[hits[0]+1:hits[0]+1] = b; continue
        na = [norm(l) for l in a]; n = len(na)
        hits = [k for k in range(len(no)-n+1) if no[k:k+n] == na]
        if len(hits) != 1: return None
        out[hits[0]:hits[0]+n] = b
    return out
for p in sys.argv[1:]:
    L = open(p).read().split('\n'); res = []; i = 0; n = done = 0
    while i < len(L):
        if L[i].startswith('<<<<<<<'):
            n += 1; j = i; b = m = None
            while not L[j].startswith('>>>>>>>'):
                if L[j].startswith('|||||||') and b is None: b = j
                if L[j].startswith('=======') and m is None: m = j
                j += 1
            ours, base, theirs = L[i+1:b], L[b+1:m], L[m+1:j]
            r = replay(base, ours, theirs) if b is not None else None
            if r is None: res += L[i:j+1]
            else:
                done += 1; res += r
                print(f'--- {p} hunk {n}'); print('\n'.join(difflib.unified_diff(ours, r, lineterm='', n=0)))
            i = j + 1; continue
        res.append(L[i]); i += 1
    open(p, 'w').write('\n'.join(res)); print(p, 'hunks', n, 'transplanted', done)
