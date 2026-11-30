# Drop `const testApp = useAppContext();` and its import when nothing reads testApp.
import re,sys
for p in sys.argv[1:]:
    s=open(p).read()
    if len(re.findall(r'\btestApp\b',s))!=1: continue
    s=re.sub(r'\nconst testApp = useAppContext\(\);\n','\n',s,1)
    s=re.sub(r'import \{ useAppContext \} from "[./]+/fixtures/app-context";\n','',s,1)
    s=re.sub(r'(import \{[^}]*?)\s*useAppContext,?\s*([^}]*\} from "[./]+/fixtures/app-context";)',lambda m:m.group(1)+(' ' if not m.group(1).endswith('{') else ' ')+m.group(2),s,1)
    open(p,'w').write(s); print('dropped',p)
