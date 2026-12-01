# A test file that read the installed app reads its own test app instead:
# const testApp = useAppContext(), and getAppContext() becomes testApp().
import os, re, sys
for p in sys.argv[1:]:
    s = open(p).read()
    if 'getAppContext' not in s and ('testApp()' not in s or re.search(r'const testApp = ', s)): continue
    s = re.sub(r'^import \{ getAppContext \} from "@/app/context";\n', '', s, flags=re.M)
    s = re.sub(r'(import \{[^}]*?)\bgetAppContext,\s*', r'\1', s)
    s = re.sub(r'(import \{[^}]*?),\s*getAppContext(\s*\})', r'\1\2', s)
    s = s.replace('getAppContext()', 'testApp()')
    if not re.search(r'const testApp = useAppContext\(', s):
        rel = os.path.relpath('tests/fixtures/app-context', os.path.dirname(p))
        rel = rel if rel.startswith('.') else './' + rel
        imports = list(re.finditer(r'^import [\s\S]*?;\n', s, re.M))
        end = imports[-1].end() if imports else 0
        if 'useAppContext' not in s[:end]:
            s = s[:end] + f'import {{ useAppContext }} from "{rel}";\n' + s[end:]
            end = s.index('\n', end) + 1
        s = s[:end] + '\nconst testApp = useAppContext();\n' + s[end:]
    open(p, 'w').write(s); print('testapp', p)
