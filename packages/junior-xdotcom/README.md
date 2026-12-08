# @sentry/junior-xdotcom

X post search, post lookup, and user timelines for Junior through the X API v2, plus posts, allowlisted replies, and mention events as Junior's own X account.

```bash
pnpm add @sentry/junior @sentry/junior-xdotcom
```

```ts
import { defineJuniorPlugins } from "@sentry/junior";
import { xdotcomPlugin } from "@sentry/junior-xdotcom";

export const plugins = defineJuniorPlugins([
  xdotcomPlugin({ replyAllowlist: ["getsentry"] }),
]);
```

Setup and configuration: https://junior.sentry.dev/extend/xdotcom-plugin/
