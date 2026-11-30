# Give each call of the named helpers its app first: `app` inside a helper
# that takes one, `configured` after a config swap in the test, else testApp().
import re,sys
p=sys.argv[1]; hs=sys.argv[2:]; s=open(p).read(); n=0
starts=re.compile(r'\n\s*(?:it|test)(?:\.each\([\s\S]*?\))?\(|\n(?:export )?(?:async )?function \w+\(([^)]*)')
for h in hs:
    out=[];last=0
    for m in re.finditer(r'(?<![\w.])%s\('%re.escape(h), s):
        pre=s[max(0,m.start()-30):m.start()]
        if re.search(r'function\s+$',pre): continue
        ctxs=list(starts.finditer(s,0,m.start()))
        arg='testApp()'
        if ctxs:
            c=ctxs[-1]
            if c.group(1) is not None:
                if 'app: AppContext' in c.group(1): arg='app'
            elif 'const configured =' in s[c.start():m.start()]: arg='configured'
        out.append(s[last:m.end()]); out.append(arg if s[m.end()]==')' else arg+', '); last=m.end(); n+=1
    out.append(s[last:]); s=''.join(out)
open(p,'w').write(s); print(p,n)
