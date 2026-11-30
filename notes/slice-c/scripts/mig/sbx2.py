import re
p='tests/component/misc/sandbox-executor.test.ts'; s=open(p).read()
head_end=s.index('\ndescribe("createTestSandbox"')
head, body = s[:head_end], s[head_end:]
parts=re.split(r'(?=\n  (?:it|test)(?:\.\w+)?\(|\n    (?:it|test)(?:\.\w+)?\()', body)
multi=0
CALL=re.compile(r'\bcreateTestSandbox(Runtime)?\(')
for i,part in enumerate(parts):
    ms=list(re.finditer(r'\n(\s+)useSandboxConfig\(', part))
    if len(ms)>1: multi+=1
    cut=None
    if ms:
        m=ms[0]
        part=part[:m.start()]+'\n'+m.group(1)+'const app = useSandboxConfig('+part[m.end():]
        cut=m.start()+len('\n'+m.group(1)+'const app = useSandboxConfig(')
    def add(segment, arg):
        def r(mm):
            nxt=segment[mm.end():mm.end()+1]
            return mm.group(0)+(arg if nxt==')' else arg+', ')
        return CALL.sub(r, segment)
    if cut is None:
        part=add(part,'testApp()')
    else:
        pre, post = part[:cut], part[cut:]
        part=add(pre,'testApp()')+add(post.replace('testApp()','app'),'app')
    parts[i]=part
s=head+''.join(parts)
open(p,'w').write(s); print('multi',multi)
