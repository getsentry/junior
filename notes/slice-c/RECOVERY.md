# Recovery status

Files rebuilt from the event log of agent:627e57d3dfe1819ab77291d39a7af844 after the sandbox reset. "full" means the newest whole-file write or print plus every later edit found. An edit in an event that search did not return can still be missing.

## scripts/mig/

- cappbefore2.py: full (17228)
- cappbefore.py: full (16440, 16443)
- helperize.cjs: full (16103)
- honoapi.py: full (17073)
- dropunused.py: full (17235)
- hoist.cjs: full (14215)
- hoist2.cjs: full (17177 sed from hoist.cjs, 17180, 17183)
- unit.cjs: full (15652)
- unit2.cjs: full (15701, 15704)
- unit3.cjs: full (15791 sed from unit2.cjs)
- fixtures.cjs: full (14056, 14170)
- dedupe.py: full (16106, 16109)
- addarg.cjs: full (14174)
- hook.cjs: full (15830)
- addhook.cjs: full (16389)
- hbuild.cjs: full (15779)
- imports.py: full (14137)
- unused.py: full (14242)
- qapp.cjs: full (14266)
- swaps.cjs: full (14476)
- dropclose.py: full (14117)
- callsites.py: full (17100)
- ctxfile.py: full (18348, 18376)
- survey.py: full (18352)
- ev2.py: full (16282)
- sbx2.py: full (16300)
- built.py: full (17023)
- blockctx.py: full (18526)
- walk.py: partial (18390 append only; base script not found; 18400 and 18430 edits target the missing part)
- imports2.py: not found (used from 14756; no creating event found)

## scripts/

- step.sh: full (print 18033, patch 18614)
- cont.sh: full (print 17406; created 14693, edited 15385 and later)
- mres.sh: full (14614; matches print 17997)
- gate-recovered.sh: full (14687; matches print 18173). Named -recovered because scripts/gate.sh exists.
- perfile.mjs: full (print 13871, patch 13876)
- walk.cjs: full (9749)
- walk2.cjs: full (print 11881; matches later prints 12772, 13886)
- fixratchets.py: full (9408; matches prints 13934, 16800, 16803)
- metrics.py: full (9393; matches print 14315)
- gen-updating.py: full (17833, 17836, 17842)
- headsup.sh: full (17824)
- ab2.sh: full (18721)
- fixup.sh: full (12819, 12828)
- exact.sh: full (12980)
- unrename.py: full (13909, 13918)

## Drafts

- report-title-followup.md: full (print 17659, patch 17661). Line 7 replaced with the corrected title-wait statement.
- read-these-1-8.md: full (13376, 13998)
- report-readthese-extra.md: full (16575; the append created the file)
- report-updating-open-prs.md: partial (print 17840; the 17842 regeneration was only printed in part)
- report-timing.md: full (11260, 11267; matches print 18651)
- report-renames.md: full (print 17771)
- pr33-body.md: full (10355, 10357, 10383, 10388, 10421; matches print 10722)
- plan.md: full (12611 and appends through 18946)
- pre-rebase.txt: partial (print 13883; later SHA rewrites at 15576, 16051, 16796 not printed in full)
- nb-4757.md: full (print 17380)
- nb-4758.md: full (print 16847)
- nb-4775.md: full (print 16948)
- nb-4775-v2.md: full (print 17883)
- read-these-reviewer-4718-4728.md: full (user_message 13373; also 16565). No second message with the #4718–#4728 lists was found.
