p='tests/component/events/event-automation-match-data.test.ts'; s=open(p).read()
a='''    try {
      await createApp({ plugins: defineJuniorPlugins([githubPlugin()]) });
'''
assert s.count(a)==1
s=s.replace(a,'''    const { context } = await createApp({
      plugins: defineJuniorPlugins([githubPlugin()]),
    });
    try {
''')
s=s.replace('getAppContext()','context')
s=s.replace('import { getAppContext } from "@/app/context";\n','')
open(p,'w').write(s); print(s.count('getAppContext'))
p='tests/component/events/quiet-events.test.ts'; s=open(p).read()
a='''  let events: ToolRegistrationHookContext["events"] | undefined;
  await createApp({'''
assert s.count(a)==1
s=s.replace(a,'''  let events: ToolRegistrationHookContext["events"] | undefined;
  const { context } = await createApp({''')
s=s.replace('    app: getAppContext(),','    app: context,')
s=s.replace('import { getAppContext } from "@/app/context";\n','')
open(p,'w').write(s); print(s.count('getAppContext'))
