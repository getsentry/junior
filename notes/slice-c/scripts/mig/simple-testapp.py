# Codemod: a test file that only reads the installed app with getAppContext()
# reads the app that a file-scope `const testApp = useAppContext()` holds.
# Only for files with no createApp, no own install, and no config patches.
import os, re, sys
for path in sys.argv[1:]:
    s = open(path).read()
    imp = 'import { getAppContext } from "@/app/context";\n'
    assert imp in s, path
    s = s.replace(imp, '', 1)
    rel = os.path.relpath('tests/fixtures/app-context', os.path.dirname(path))
    if not rel.startswith('.'):
        rel = './' + rel
    lines = s.split('\n')
    # End of the last import statement in the leading import block. Imports
    # inside template strings later in the file do not count.
    last = None
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith('import '):
            j = i
            while not lines[j].rstrip().endswith(';'):
                j += 1
            last = j
            i = j + 1
        elif line.strip() == '' or line.lstrip().startswith(('//', '/*', '*')):
            i += 1
        else:
            break
    assert last is not None, path
    lines[last+1:last+1] = [f'import {{ useAppContext }} from "{rel}";', '', 'const testApp = useAppContext();']
    s = '\n'.join(lines)
    s = re.sub(r'\bgetAppContext\(\)', 'testApp()', s)
    assert 'getAppContext' not in s, path
    open(path, 'w').write(s)
print(len(sys.argv) - 1, 'files')
