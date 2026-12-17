# @sentry/junior-hex

Hex data warehouse queries for Junior through Hex's hosted MCP server.

```bash
pnpm add @sentry/junior @sentry/junior-hex
```

```ts
import { defineJuniorPlugins } from "@sentry/junior/plugins";
import { hexPlugin } from "@sentry/junior-hex";

export const plugins = defineJuniorPlugins([hexPlugin()]);
```

Setup and configuration: https://junior.sentry.dev/extend/hex-plugin/
