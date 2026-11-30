# Rename repeated `const <name> = ` declarations inside one test body:
# the 2nd becomes secondApp, the 3rd thirdApp, and later uses follow.
import re,sys
ORD=['secondApp','thirdApp','fourthApp','fifthApp']
for p in sys.argv[1:]:
    s=open(p).read()
    parts=re.split(r'(?=\n  (?:it|test)(?:\.\w+)?\(|\n    (?:it|test)(?:\.\w+)?\()', s)
    out=[]; n=0
    for part in parts:
        for name in ['builtApp','app','created','configured']:
            decl=f'const {name} = '
            if part.count(decl)>1:
                idx=[m.start() for m in re.finditer(re.escape(decl),part)]
                segs=[part[:idx[1]]]+[part[idx[k]:(idx[k+1] if k+1<len(idx) else len(part))] for k in range(1,len(idx))]
                for k in range(1,len(segs)):
                    new=ORD[k-1] if name!='created' else ORD[k-1].replace('App','Created')
                    segs[k]=re.sub(r'(?<![.\w])%s\b(?!\s*:(?!:))'%name,new,segs[k]); n+=1
                part=''.join(segs)
        out.append(part)
    open(p,'w').write(''.join(out)); print(p,n)
