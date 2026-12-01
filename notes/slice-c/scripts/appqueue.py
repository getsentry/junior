# Old harness.withAppQueue(() => fn(getAppContext(), ...)) callbacks become
# fn(harness.withAppQueue(getAppContext()), ...): the fixture now returns an app.
import re, sys
for p in sys.argv[1:]:
    s = open(p).read(); o = s
    pat = re.compile(r'(\w+)\.withAppQueue\(\(\) =>\s*(\w+)\(getAppContext\(\),')
    while True:
        m = pat.search(s)
        if not m: break
        i = m.end(); depth = 1
        while depth:
            c = s[i]; depth += (c == '(') - (c == ')'); i += 1
        inner_end = i  # after fn's ')'
        j = inner_end
        tail = re.match(r'\s*,?\s*\)', s[j:])
        assert tail, p
        call = s[m.start(2):inner_end].replace('getAppContext(),', f'{m.group(1)}.withAppQueue(getAppContext()),', 1)
        s = s[:m.start()] + call + s[j + tail.end():]
    if s != o: open(p, 'w').write(s); print('fixed', p)
