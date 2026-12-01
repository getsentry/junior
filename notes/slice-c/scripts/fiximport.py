# Add the AppContext type import where tsc cannot find the name.
import re, sys
for f in sorted({m.group(1) for e in open(sys.argv[1]) if (m := re.match(r"(\S+?)\(\d+,\d+\): error TS2304: Cannot find name 'AppContext'", e))}):
    t = open(f).read(); open(f, 'w').write('import type { AppContext } from "@/app/context-types";\n' + t); print('import', f)
