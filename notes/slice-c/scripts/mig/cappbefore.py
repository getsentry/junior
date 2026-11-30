# A describe whose beforeEach runs createApp: hold that app in a describe
# `let app`, and have file-local helpers that read it take it first.
# usage: cappbefore.py <file> <helper>...
import re,sys,subprocess
p=sys.argv[1]; helpers=sys.argv[2:]
if helpers and not '--no-helperize' in sys.argv:
    subprocess.run(['node','/tmp/jr/mig/helperize.cjs',p]+helpers,check=True)
helpers=[h for h in helpers if not h.startswith('--')]
s=open(p).read()
# 2. call sites get the app first
for h in helpers:
    def r(m):
        nxt=s2[m.end():m.end()+1]
        return m.group(0)+('app' if nxt==')' else 'app, ')
    s2=s
    out=[];last=0
    for m in re.finditer(r'(?<!\w)(?<![^.]\.)%s\('%re.escape(h), s):
        before=s[max(0,m.start()-20):m.start()]
        if re.search(r'function\s+$',before) or re.search(r'const\s+$',before): continue
        if s[m.end():m.end()+len('app')]=='app' and s[m.end()+3] in ',)': continue
        out.append(s[last:m.end()]); out.append('app' if s[m.end()]==')' else 'app, '); last=m.end()
    out.append(s[last:]); s=''.join(out)
# 3. the describe holds the beforeEach's app
m=re.search(r'\n()  beforeEach\(async \(\) => \{\n    await createApp\(', s)
assert m, 'no createApp beforeEach'
j=m.end(); depth=1
while depth:
    c=s[j]; depth+=(c in '([{')-(c in ')]}'); j+=1
call=s[m.end():j]
s=s[:m.start()]+'\n'+m.group(1)+'  let app: AppContext;\n\n  beforeEach(async () => {\n    ({ context: app } = await createApp('+call+')'+s[j:]
d=s.rfind('\ndescribe(',0,m.start())
s=s[:d]+s[d:].replace('testApp()','app')
open(p,'w').write(s); print(p,'ok')
