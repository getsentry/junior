#!/usr/bin/env python3
"""In the test whose title starts with TITLE, read the app from a local
`appContext` that patchConfig() reassigns. usage: blockctx.py FILE TITLE [const]"""
import re, sys
f, title = sys.argv[1], sys.argv[2]; mode = sys.argv[3] if len(sys.argv) > 3 else "let"
L = open(f).read().split("\n")
st = next(i for i, l in enumerate(L) if re.match(r'^\s*it\("' + re.escape(title), l))
ind = re.match(r'\s*', L[st]).group(0)
en = next(i for i in range(st + 1, len(L)) if L[i] == ind + "});")
body = "\n".join(L[st + 1:en])
if mode == "const":
    # first statement patchConfig(testApp(), ...) becomes the test's app
    body = body.replace("patchConfig(testApp(),", "const appContext = patchConfig(testApp(),", 1)
    head, sep, tail = body.partition("const appContext = patchConfig(testApp(),")
    tail = tail.replace("testApp()", "appContext")
    body = head + sep + tail
else:
    body = re.sub(r'^(\s*)patchConfig\(testApp\(\),', r'\1appContext = patchConfig(appContext,', body, flags=re.M)
    body = body.replace("testApp()", "appContext")
    body = ind + "  let appContext = testApp();\n" + body
L[st + 1:en] = body.split("\n")
open(f, "w").write("\n".join(L)); print("ok")
