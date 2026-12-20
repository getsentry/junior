import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { boundedFanOutRule } from "./bounded-fan-out.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const unbounded = [{ messageId: "unbounded" }];

new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
}).run("bounded-fan-out", boundedFanOutRule, {
  valid: [
    `import pLimit from "p-limit";
    const limit = pLimit(8);
    await Promise.all(ids.map((id) => limit(() => read(id))));`,
    `import pLimit from "p-limit";
    const limit = pLimit(8);
    await Promise.all(ids.map(async (id) => (await limit(() => read(id))) ?? fallback));`,
    `import pLimit from "p-limit";
    const limit = pLimit(8);
    const read = (id) => limit(() => load(id));
    await Promise.all(ids.map(read));`,
    "await Promise.all(pending.map((entry) => entry.promise));",
    "const rows = ids.map(async (id) => read(id));",
    "await Promise.all([a, b].map(async (id) => read(id)));",
    "await Promise.all(([a, b] as const).map((id) => read(id)));",
    `const ids = [a, b] as const;
    await Promise.all(ids.map(read));`,
    `const ids = [a, b] satisfies [string, string];
    await Promise.all(ids.map(read));`,
    `const ids: readonly [string, string] = actorIds(user);
    await Promise.all(ids.map((id) => read(id)));`,
    `async function run(ids: [string, string, string]) {
      await Promise.all(ids.map((id) => read(id)));
    }`,
    `const MAX = 3;
    const first = items.slice(0, MAX);
    await Promise.all(first.map((item) => read(item)));`,
    "await Promise.all(items.slice(0, 3).map((item) => read(item)));",
    "await Promise.all(Array.from({ length: 3 }, () => read()));",
  ],
  invalid: [
    {
      code: "await Promise.all(ids.map(async (id) => read(id)));",
      errors: unbounded,
    },
    {
      code: "await Promise.allSettled(ids.map(async function (id) { return read(id); }));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.map((id) => read(id)));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.map((id) => { return read(id); }));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.map(read));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.map(store.read));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.flatMap((id) => [read(id), write(id)]));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(ids.flatMap(async (id) => read(id)));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(Array.from(ids, (id) => read(id)));",
      errors: unbounded,
    },
    {
      code: "await Promise.all(Array.from({ length: count }, () => read()));",
      errors: unbounded,
    },
    {
      code: `const reads = ids.map(async (id) => read(id));
      await Promise.all(reads);`,
      errors: unbounded,
    },
    {
      code: "await Promise.all([...ids].map(async (id) => read(id)));",
      errors: unbounded,
    },
    {
      code: `const ids = [a];
      ids.push(...more);
      await Promise.all(ids.map((id) => read(id)));`,
      errors: unbounded,
    },
    {
      code: `async function run(ids: readonly string[]) {
        await Promise.all(ids.map((id) => read(id)));
      }`,
      errors: unbounded,
    },
    {
      code: "await Promise.all(items.slice(0, count).map((item) => read(item)));",
      errors: unbounded,
    },
    {
      code: `const limit = makeLimit(8);
      await Promise.all(ids.map(async (id) => limit(() => read(id))));`,
      errors: unbounded,
    },
  ],
});
