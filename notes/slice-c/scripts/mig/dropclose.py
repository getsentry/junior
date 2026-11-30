# Delete closeConversationFixture (it closed the app's state and SQL, which the
# app fixture closes) and the closes in tearDownInboxItemCards.
import re,subprocess,os
os.chdir('/vercel/sandbox/repos/junior/packages/junior')
files=subprocess.run(['grep','-rl','closeConversationFixture','tests','--include=*.ts'],capture_output=True,text=True).stdout.split()
for f in files:
    s=open(f).read(); o=s
    if f=='tests/fixtures/conversation.ts':
        s=re.sub(r'\n/\*\* Release state \+ SQL handles opened by `createConversationFixture`\. \*/\nexport async function closeConversationFixture\(\): Promise<void> \{\n  await getAppContext\(\)\.state\.close\(\);\n  await getAppContext\(\)\.sql\.close\(\);\n\}\n','\n',s)
        s=s.replace(' * Callers should run `closeConversationFixture` from `afterEach`.\n','')
    else:
        s=re.sub(r'^[ \t]*afterEach\(closeConversationFixture\);\n','',s,flags=re.M)
        s=re.sub(r'^[ \t]*await closeConversationFixture\(\);\n','',s,flags=re.M)
        s=re.sub(r'^([ \t]*)closeConversationFixture,\n','',s,flags=re.M)
        s=re.sub(r'import \{ closeConversationFixture \} from "[./]+/fixtures/conversation";\n','',s)
        s=re.sub(r'import \{ closeConversationFixture, ','import { ',s)
        s=re.sub(r', closeConversationFixture \}',' }',s)
        # empty hooks
        s=re.sub(r'\n[ \t]*afterEach\(async \(\) => \{\n[ \t]*\}\);\n','\n',s)
    if 'closeConversationFixture' in s: print('LEFT',f)
    if s!=o: open(f,'w').write(s)
f='tests/fixtures/slack/inbox-item-cards.ts'; s=open(f).read()
a="""/** Restore the env, state, and database after each test. */
export async function tearDownInboxItemCards(): Promise<void> {
  vi.unstubAllEnvs();
  resetSlackApiMockState();
  await getAppContext().state.close();
  await getAppContext().sql.close();
}"""
assert a in s
s=s.replace(a,"""/** Restore the env and the Slack API mock after each test. */
export function tearDownInboxItemCards(): void {
  vi.unstubAllEnvs();
  resetSlackApiMockState();
}""")
open(f,'w').write(s)
