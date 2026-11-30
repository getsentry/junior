# Rewrite stack commits #4727..#4765 so they keep the old name getTurnLifecycle
# (still banned); #4766 and above keep their trees, so the rename lands in #4766.
import subprocess, re, json, collections, os, sys
R='/vercel/sandbox/repos/junior'; WT='/tmp/wt-un'; BIN=R+'/node_modules/.bin'
def g(*a, cwd=R, env=None, inp=None):
    return subprocess.run(['git',*a],cwd=cwd,capture_output=True,text=True,check=True,env=env,input=inp).stdout.strip()
rows=[l.split() for l in open('/tmp/jr/pre-rebase.txt') if l.strip()]
start=[r[0] for r in rows].index('4727'); stop=[r[0] for r in rows].index('4766')
parent=g('rev-parse',rows[start-1][2])
assert parent==g('rev-parse',rows[start-1][1])
if os.path.exists(WT): subprocess.run(['git','worktree','remove','--force',WT],cwd=R)
g('worktree','add','-q','--detach',WT,rows[start][2])
newheads={}
for i,(num,br,sha) in enumerate(rows[start:],start):
    meta=g('log','-1','--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI',sha).split('\0')
    msg=g('log','-1','--format=%B',sha)
    env=dict(os.environ,GIT_AUTHOR_NAME=meta[0],GIT_AUTHOR_EMAIL=meta[1],GIT_AUTHOR_DATE=meta[2],GIT_COMMITTER_NAME=meta[3],GIT_COMMITTER_EMAIL=meta[4],GIT_COMMITTER_DATE=meta[5])
    if i<stop:
        g('checkout','-q','-f','--detach',sha,cwd=WT); g('clean','-fdq',cwd=WT)
        files=[f for f in g('grep','-l','createTurnLifecycle',cwd=WT).split('\n') if f]
        for f in files:
            p=os.path.join(WT,f); s=open(p).read(); open(p,'w').write(s.replace('createTurnLifecycle','getTurnLifecycle'))
        tsf=[f for f in files if f.endswith('.ts')]
        subprocess.run([BIN+'/oxfmt',*tsf],cwd=WT,capture_output=True)
        y=os.path.join(WT,'ast-grep/rules/no-host-globals-baseline.yml'); lines=open(y).read().split('\n')
        ri=[k for k,l in enumerate(lines) if l.strip().startswith('regex: ^(getAppContext|')][0]
        if '|getTurnLifecycle|' not in lines[ri]:
            assert '|getConversationMessageSearchStore|' in lines[ri]
            lines[ri]=lines[ri].replace('|getConversationMessageSearchStore|','|getConversationMessageSearchStore|getTurnLifecycle|')
        ii=lines.index('ignores:'); bi=lines.index('  baseline:'); rl=lines.index('rule:')
        open('/tmp/jr/un-r.yml','w').write('\n'.join(lines[:ii]+lines[rl:]))
        out=subprocess.run([BIN+'/ast-grep','scan','--rule','/tmp/jr/un-r.yml','--json=compact','packages/junior/src'],cwd=WT,capture_output=True,text=True).stdout
        c=collections.Counter(m['file'] for m in json.loads(out or '[]'))
        fs=sorted(c)
        new=lines[:ii+1]+[f'  - {f}' for f in fs]+lines[bi-1:bi+1]+[f'    {f}: {c[f]}' for f in fs]+lines[rl:]
        assert lines[bi-1]=='metadata:', lines[bi-1]
        open(y,'w').write('\n'.join(new))
        g('add','-A',cwd=WT); tree=g('write-tree',cwd=WT)
        total=sum(c.values())
    else:
        tree=g('rev-parse',sha+'^{tree}'); total=None
    new=g('commit-tree',tree,'-p',parent,env=env,inp=msg)
    newheads[br]=new; parent=new
    print(num,br,sha[:9],'->',new[:9],'nhg',total,flush=True)
json.dump(newheads,open('/tmp/jr/unrename-heads.json','w'),indent=1)
