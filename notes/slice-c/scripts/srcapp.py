# Replace each getAppContext() in src with the app that its function can reach:
# options.app, an `app` param, or deps/ctx/args.app. With none, use `app` and let
# addparam.py add the param and fixargs.py thread it through the callers.
import re, subprocess, sys
files = subprocess.run(['git', 'grep', '-l', 'getAppContext()', '--', 'src'], capture_output=True, text=True).stdout.split()
FN = re.compile(r'^(?:export )?(?:async )?function\*?\s+\w+|^(?:export )?const \w+ = (?:async )?\(|^  (?:async )?\w+\([^)]*$|^\s*(?:async )?\w+\(.*\)\s*(?::[^{]*)?\{\s*$')
for f in files:
    lines = open(f).read().split('\n'); out = []
    for i, l in enumerate(lines):
        if 'getAppContext()' not in l: continue
        j = i
        while j > 0 and not re.match(r'^(?:export )?(?:async )?function|^(?:export )?const \w+ =', lines[j]): j -= 1
        body = '\n'.join(lines[j:i + 1])
        header = body[:body.find('{', body.find(')')) + 1] if ')' in body else body
        if 'options.app' in body or re.search(r'\boptions\b', header) and re.search(r'^\s*app:', '\n'.join(lines[:j]), re.M): pick = 'options.app'
        elif re.search(r'[(,]\s*app\??:', header) or re.search(r'^\s*app\??:', header, re.M): pick = 'app'
        else:
            m = re.search(r'\b(deps|ctx|args|input|params|options)\.app\b', body)
            pick = m.group(0) if m else 'app'
        lines[i] = l.replace('getAppContext()', pick)
        print(f'{f}:{i+1} -> {pick}')
    text = '\n'.join(lines)
    text = re.sub(r'^import \{ getAppContext \} from "@/app/context";\n', '', text, flags=re.M)
    text = re.sub(r'(import \{[^}]*)\bgetAppContext,\s*', r'\1', text)
    open(f, 'w').write(text)
