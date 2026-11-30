# After a test body builds an app with createApp or createGitHubApp, read
# that app's context instead of testApp() for the rest of the block.
# usage: built.py <file>...
import re,sys
def ind(l): return len(l)-len(l.lstrip())
for p in sys.argv[1:]:
    L=open(p).read().split('\n'); n=0; i=0
    while i<len(L):
        l=L[i]; m=None; ctx=None
        if re.match(r'^\s*await createApp\(',l):
            L[i]=re.sub(r'await createApp\(','const created = await createApp(',l,1); ctx='created.context'
        elif (m:=re.match(r'^\s*const (\w+) = await createApp\(',l)):
            ctx=f'{m.group(1)}.context'
        elif (m:=re.match(r'^\s*const \{ app: (\w+) \} = await createApp\(',l)):
            L[i]=l.replace('{ app: %s }'%m.group(1),'{ app: %s, context: created }'%m.group(1)); ctx='created'
        elif (m:=re.match(r'^(\s*)(?:const (\w+) = )?await createGitHubApp\(',l)):
            b='{ app: %s, context: created }'%m.group(2) if m.group(2) else '{ context: created }'
            L[i]=re.sub(r'(?:const \w+ = )?await createGitHubApp\(','const %s = await createGitHubApp('%b,l,1); ctx='created'
        if ctx and ind(l)>0:
            base=ind(l); j=i+1; cur=ctx
            while j<len(L) and (L[j].strip()=='' or ind(L[j])>=base):
                s=L[j]
                if re.match(r'^\s*patchConfig\(testApp\(\),',s):
                    s=s.replace('patchConfig(testApp(),','const configured = patchConfig(%s,'%cur,1); L[j]=s; cur='configured'; n+=1
                elif 'const configured = patchConfig(testApp(),' in s:
                    L[j]=s.replace('patchConfig(testApp(),','patchConfig(%s,'%cur,1); cur='configured'; n+=1
                elif 'testApp()' in s:
                    L[j]=s.replace('testApp()',cur); n+=1
                j+=1
        i+=1
    open(p,'w').write('\n'.join(L)); print(p,n)
