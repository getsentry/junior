# A helper that takes `app: AppContext` and also builds `const app = new
# Hono`: name the Hono app `api`.
import re,sys
for p in sys.argv[1:]:
    s=open(p).read(); n=0
    for m in list(re.finditer(r'\n(async )?function \w+\(\s*app: AppContext[^{]*\{', s))[::-1]:
        j=m.end(); depth=1
        while depth:
            c=s[j]; depth+=(c=='{')-(c=='}'); j+=1
        body=s[m.end():j]
        if not re.search(r'const app = new Hono',body): continue
        b=body.replace('const app = new Hono','const api = new Hono')
        b=re.sub(r'\bapp\.(use|route|request|get|post|put|delete|fetch|on)\b',r'api.\1',b)
        b=re.sub(r'\breturn app;','return api;',b)
        b=b.replace('{ app: app }','{ app }')
        s=s[:m.end()]+b+s[j:]; n+=1
    open(p,'w').write(s); print(p,n)
