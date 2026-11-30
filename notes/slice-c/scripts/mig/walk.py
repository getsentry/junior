# PARTIAL: the base script (arg parsing, start_re, fn_re, --helper rewrite) was not found in the event log; only the post-pass appended at seq 18390 is here. Edits at 18400 and 18430 targeted the missing part.

# Post-pass: drop context consts that a block never reads, then renumber.
s = open(a.file).read()
L = s.split("\n")
starts = [i for i, l in enumerate(L) if start_re.match(l) or re.match(r'^(describe|it|test)\(', l) or fn_re.match(l)] + [len(L)]
for bi in range(len(starts) - 1):
    b0, b1 = starts[bi], starts[bi + 1]
    block = "\n".join(L[b0:b1])
    for v in sorted(set(re.findall(r'\b(appContext\d*)\b', block))):
        if len(re.findall(r'\b' + v + r'\b', block)) == 1:
            block = re.sub(r'const ' + v + r' = (installTestAppContext\()', r'\1', block)
            block = re.sub(r'const \{ context: ' + v + r' \} = (await )', r'\1', block)
            block = re.sub(r'const \{ app: (\w+), context: ' + v + r' \} =', r'const { app: \1 } =', block)
    decl = re.findall(r'(?:const |context: )(appContext\d*)\b', block)
    if decl and "appContext" not in decl and not re.search(r'appContext: AppContext', block):
        nums = sorted(decl, key=lambda x: int(x[10:] or 1))
        mp = {old: ("appContext" if k == 0 else f"appContext{k+1}") for k, old in enumerate(nums)}
        block = re.sub(r'\b(appContext\d+)\b', lambda mo: mp.get(mo.group(1), mo.group(1)), block)
    L[b0:b1] = block.split("\n")
open(a.file, "w").write("\n".join(L))
