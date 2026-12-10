# @sentry/junior-injection-scan

Warns Junior's agent about tool results that try to direct it, such as
planted instructions in an issue, a web page, or a file.

```bash
pnpm add @sentry/junior @sentry/junior-injection-scan
```

```ts
import { defineJuniorPlugins } from "@sentry/junior";
import { injectionScanPlugin } from "@sentry/junior-injection-scan";

export const plugins = defineJuniorPlugins([injectionScanPlugin()]);
```
