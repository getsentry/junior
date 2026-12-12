import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import starlight from "@astrojs/starlight";
import sentryStarlightTheme, {
  monochromeCodeTheme,
} from "@sentry/starlight-theme";
import { sentryAgentMarkdown } from "@sentry/starlight-theme/agent-markdown";
export default defineConfig({
  site: "https://junior.sentry.dev",
  redirects: {
    "/concepts/conversation-status": "/concepts/threads/lifecycle",
    "/concepts/execution-model": "/concepts/threads/execution-model",
    "/concepts/credentials-and-oauth":
      "/concepts/security-and-authority/credentials-and-oauth",
    "/concepts/data-and-privacy":
      "/concepts/security-and-authority/data-and-privacy",
    "/extend/memory-plugin": "/operate/memory",
    "/get-started": "/start-here/quickstart",
    "/get-started/index": "/start-here/quickstart",
    "/get-started/quickstart": "/start-here/quickstart",
    "/start-here/deploy": "/start-here/deploy-to-vercel",
    "/deploy": "/start-here/deploy-to-vercel",
    "/deploy/vercel": "/start-here/deploy-to-vercel",
    "/extend/custom-plugins": "/extend/build-a-plugin",
    "/extend/plugins-overview": "/extend",
    "/extend/amplitude": "/extend/amplitude-plugin",
    "/extend/cloudflare": "/extend/cloudflare-plugin",
    "/extend/datadog": "/extend/datadog-plugin",
    "/extend/excalidraw": "/extend/excalidraw-plugin",
    "/extend/figma": "/extend/figma-plugin",
    "/extend/hex": "/extend/hex-plugin",
    "/extend/pagerduty": "/extend/pagerduty-plugin",
    "/extend/restream": "/extend/restream-plugin",
    "/plugins/overview": "/extend",
    "/plugins/agent-browser": "/extend/agent-browser-plugin",
    "/plugins/amplitude": "/extend/amplitude-plugin",
    "/plugins/cloudflare": "/extend/cloudflare-plugin",
    "/plugins/datadog": "/extend/datadog-plugin",
    "/plugins/github": "/extend/github-plugin",
    "/plugins/hex": "/extend/hex-plugin",
    "/plugins/linear": "/extend/linear-plugin",
    "/plugins/maintenance": "/extend/maintenance-plugin",
    "/plugins/notion": "/extend/notion-plugin",
    "/plugins/scheduler": "/concepts/automations",
    "/extend/scheduler-plugin": "/concepts/automations",
    "/plugins/sentry": "/extend/sentry-plugin",
    "/plugins/vercel": "/extend/vercel-plugin",
    "/extend/vercel": "/extend/vercel-plugin",
    "/extend/xdotcom": "/extend/xdotcom-plugin",
    "/operate/telemetry-runbooks": "/operate/reliability-runbooks",
    "/operate/security": "/operate/security-hardening",
    "/operate/reliability": "/operate/reliability-runbooks",
    "/operate/snapshots": "/operate/sandbox-snapshots",
    "/integrate/existing-app": "/start-here/existing-app",
    "/concepts/thread-routing": "/concepts/threads",
    "/concepts/conversations": "/concepts/threads",
    "/concepts/conversations/lifecycle": "/concepts/threads/lifecycle",
    "/concepts/conversations/execution-model":
      "/concepts/threads/execution-model",
  },
  integrations: [
    starlight({
      title: "Junior",
      description:
        "Production docs for Junior, the Slack bot runtime for Hono and Nitro apps.",
      favicon: "/favicon.png",
      customCss: [
        "@fontsource-variable/inter/wght.css",
        "@fontsource-variable/outfit/wght.css",
        "./src/styles/custom.css",
      ],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/getsentry/junior",
        },
      ],
      sidebar: [
        {
          label: "Start Here",
          items: [
            { label: "Overview", link: "/start-here/overview/" },
            { label: "Using Junior", link: "/start-here/using-junior/" },
            { label: "Quickstart", link: "/start-here/quickstart/" },
            {
              label: "Slack App Setup",
              link: "/start-here/slack-app-setup/",
            },
            {
              label: "Deploy to Vercel",
              link: "/start-here/deploy-to-vercel/",
            },
            {
              label: "Existing App",
              link: "/start-here/existing-app/",
            },
            {
              label: "Verify & Troubleshoot",
              link: "/start-here/verify-and-troubleshoot/",
            },
          ],
        },
        {
          label: "Concepts",
          items: [
            {
              label: "Threads",
              items: [
                { label: "Overview", link: "/concepts/threads/" },
                {
                  label: "Lifecycle",
                  link: "/concepts/threads/lifecycle/",
                },
                {
                  label: "Execution Model",
                  link: "/concepts/threads/execution-model/",
                },
              ],
            },
            {
              label: "Skills & Plugins",
              items: [
                { label: "Overview", link: "/concepts/skills-and-plugins/" },
                {
                  label: "Just-in-Time Steering",
                  link: "/concepts/skills-and-plugins/just-in-time-steering/",
                },
              ],
            },
            { label: "Watches", link: "/concepts/watches/" },
            { label: "Automations", link: "/concepts/automations/" },
            { label: "Code Changes", link: "/concepts/code-changes/" },
            {
              label: "Security & Authority",
              items: [
                {
                  label: "Overview",
                  link: "/concepts/security-and-authority/",
                },
                {
                  label: "Guardian",
                  link: "/concepts/security-and-authority/guardian/",
                },
                {
                  label: "Credentials & OAuth",
                  link: "/concepts/security-and-authority/credentials-and-oauth/",
                },
                {
                  label: "Data & Privacy",
                  link: "/concepts/security-and-authority/data-and-privacy/",
                },
              ],
            },
          ],
        },
        {
          label: "Extend",
          items: [
            { label: "Plugins", link: "/extend/" },
            { label: "Build a Plugin", link: "/extend/build-a-plugin/" },
            {
              label: "Workload Identity Credentials",
              link: "/extend/workload-identity/",
            },
            {
              label: "Agent Browser Plugin",
              link: "/extend/agent-browser-plugin/",
            },
            {
              label: "Amplitude Plugin",
              link: "/extend/amplitude-plugin/",
            },
            {
              label: "Cloudflare Plugin",
              link: "/extend/cloudflare-plugin/",
            },
            { label: "Datadog Plugin", link: "/extend/datadog-plugin/" },
            {
              label: "Excalidraw Plugin",
              link: "/extend/excalidraw-plugin/",
            },
            { label: "Figma Plugin", link: "/extend/figma-plugin/" },
            { label: "TTS Plugin", link: "/extend/tts-plugin/" },
            { label: "GitHub Plugin", link: "/extend/github-plugin/" },
            { label: "Hex Plugin", link: "/extend/hex-plugin/" },
            { label: "Linear Plugin", link: "/extend/linear-plugin/" },
            {
              label: "Maintenance Plugin",
              link: "/extend/maintenance-plugin/",
            },
            { label: "Notion Plugin", link: "/extend/notion-plugin/" },
            {
              label: "PagerDuty Plugin",
              link: "/extend/pagerduty-plugin/",
            },
            { label: "Restream Plugin", link: "/extend/restream-plugin/" },
            { label: "Sentry Plugin", link: "/extend/sentry-plugin/" },
            { label: "Vercel Plugin", link: "/extend/vercel-plugin/" },
            { label: "Vimeo Plugin", link: "/extend/vimeo-plugin/" },
            { label: "X Plugin", link: "/extend/xdotcom-plugin/" },
          ],
        },
        {
          label: "Operate",
          items: [
            { label: "Observability", link: "/operate/observability/" },
            {
              label: "Reliability Runbooks",
              link: "/operate/reliability-runbooks/",
            },
            {
              label: "Security Hardening",
              link: "/operate/security-hardening/",
            },
            { label: "Dashboard", link: "/operate/dashboard/" },
            { label: "Memory", link: "/operate/memory/" },
            { label: "MCP Server", link: "/operate/mcp-server/" },
            {
              label: "Sandbox Snapshots",
              link: "/operate/sandbox-snapshots/",
            },
            {
              label: "Vercel Log Drains",
              link: "/operate/vercel-log-drains/",
            },
          ],
        },
        {
          label: "CLI",
          items: [
            { label: "junior init", link: "/cli/init/" },
            { label: "junior admin", link: "/cli/admin/" },
            { label: "junior chat", link: "/cli/chat/" },
            { label: "junior check", link: "/cli/check/" },
            {
              label: "junior snapshot create",
              link: "/cli/snapshot-create/",
            },
            { label: "junior upgrade", link: "/cli/upgrade/" },
          ],
        },
        {
          label: "Reference",
          items: [
            {
              label: "Config & Environment",
              link: "/reference/config-and-env/",
            },
            {
              label: "Route & Handler Surface",
              link: "/reference/handler-surface/",
            },
            {
              label: "Plugin Auth & Context",
              link: "/reference/runtime-commands/",
            },
          ],
        },
        {
          label: "Contribute",
          items: [
            { label: "Development", link: "/contribute/development/" },
            { label: "Testing", link: "/contribute/testing/" },
            {
              label: "Local Agent Validation",
              link: "/contribute/local-agent-validation/",
            },
            {
              label: "Documentation Guidelines",
              link: "/contribute/documentation-guidelines/",
            },
            { label: "Releasing", link: "/contribute/releasing/" },
          ],
        },
      ],
      // The shared theme is dark only. Junior's Product style has light and
      // dark, so keep the theme picker and add a light code theme.
      expressiveCode: {
        themes: [monochromeCodeTheme, "github-light"],
        useStarlightDarkModeSwitch: true,
        styleOverrides: {
          codeBackground: "var(--ve-code-bg)",
          codeForeground: "var(--ve-text)",
          focusBorder: "var(--jr-accent)",
          frames: {
            editorActiveTabBackground: "var(--ve-code-bg)",
            editorBackground: "var(--ve-code-bg)",
            editorTabBarBackground: "var(--ve-code-bg)",
            terminalBackground: "var(--ve-code-bg)",
            terminalTitlebarBackground: "var(--ve-code-bg)",
          },
        },
      },
      plugins: [
        sentryStarlightTheme({ hideThemeSelect: false }),
        sentryAgentMarkdown(),
      ],
    }),
    // Starlight adds mdx({ optimize: true }). With Astro's Satteri MDX
    // pipeline, that renders Expressive Code's inline <style> as an empty
    // element with a literal set:html attribute, so .mdx pages lose code
    // block styles. Keep the optimization but leave <style> alone.
    mdx({ optimize: { ignoreElementNames: ["style"] } }),
  ],
  markdown: {
    shikiConfig: {
      theme: monochromeCodeTheme,
    },
  },
});
