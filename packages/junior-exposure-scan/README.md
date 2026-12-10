# @sentry/junior-exposure-scan

Blocks a write that sends confidential data from Junior's tool results to
people outside the company, such as customer data in a public issue.

```bash
pnpm add @sentry/junior @sentry/junior-exposure-scan
```

```ts
import { defineJuniorPlugins } from "@sentry/junior";
import { exposureScanPlugin } from "@sentry/junior-exposure-scan";

export const plugins = defineJuniorPlugins([exposureScanPlugin()]);
```
