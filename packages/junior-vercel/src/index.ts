import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { vercelDeploymentTool } from "./tools/deployment.js";
import { vercelAliasAssignTool } from "./tools/alias-assign.js";
import { vercelAliasInspectTool } from "./tools/alias-inspect.js";
import { vercelDeploymentCreateTool } from "./tools/deployment-create.js";
import { vercelDeploymentDeleteTool } from "./tools/deployment-delete.js";
import { vercelDeploymentInspectTool } from "./tools/deployment-inspect.js";
import {
  VERCEL_DEPLOYMENT_EVENTS,
  VERCEL_DEPLOYMENT_MATCH_FIELDS,
  VERCEL_DEPLOYMENT_SUGGESTED_EVENTS,
} from "./events/deployment.js";
import { vercelInboxSubjectKinds } from "./inbox-subjects.js";
import { createVercelWebhookRoute } from "./webhooks/handler.js";
import { vercelWebhookSecret } from "./webhooks/secret.js";

export function vercelPlugin(): PluginRegistration {
  return defineJuniorPlugin({
    packageName: "@sentry/junior-vercel",
    inboxSubjects: vercelInboxSubjectKinds,
    events: {
      resourceTypes: [
        {
          type: "deployment",
          supportedEvents: [...VERCEL_DEPLOYMENT_EVENTS],
          suggestedEvents: [...VERCEL_DEPLOYMENT_SUGGESTED_EVENTS],
          matchFields: VERCEL_DEPLOYMENT_MATCH_FIELDS,
        },
      ],
      events: Object.fromEntries(
        VERCEL_DEPLOYMENT_EVENTS.map((eventType) => [
          eventType,
          { reach: "all" },
        ]),
      ),
      isEnabled: () => Boolean(vercelWebhookSecret()),
    },
    manifest: {
      apiHeaders: {
        Authorization: "Bearer ${JUNIOR_VERCEL_TOKEN}",
      },
      commandEnv: {
        VERCEL_TOKEN: "host_managed_credential",
      },
      configKeys: ["project", "team"],
      description:
        "Deploy and inspect Vercel projects, manage aliases, query logs, and monitor outcomes",
      displayName: "Vercel",
      domains: ["api.vercel.com"],
      envVars: {
        JUNIOR_VERCEL_TOKEN: {},
        VERCEL_WEBHOOK_SECRET: {},
      },
      name: "vercel",
      runtimeDependencies: [
        {
          package: "vercel",
          type: "npm",
          version: "latest",
        },
      ],
    },
    hooks: {
      routes(ctx) {
        return [
          createVercelWebhookRoute({
            events: ctx.events,
            webhookSecret: vercelWebhookSecret,
          }),
        ];
      },
      tools() {
        return {
          deployment: vercelDeploymentTool,
          deploymentCreate: vercelDeploymentCreateTool,
          deploymentInspect: vercelDeploymentInspectTool,
          aliasAssign: vercelAliasAssignTool,
          aliasInspect: vercelAliasInspectTool,
          deploymentDelete: vercelDeploymentDeleteTool,
        };
      },
    },
  });
}
