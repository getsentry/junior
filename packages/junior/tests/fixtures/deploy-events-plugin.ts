// A provider plugin whose webhook route publishes deploy Events, for event
// Automation tests on each engine. One delivery publishes one copy of the
// Event for each scope that it names, with one event key.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import * as z from "zod";

export const DEPLOY_NAMESPACE = "parity-deploys";
const DEPLOY_ROUTE = "/parity/deploy-events";

const deliverySchema = z.object({
  key: z.string(),
  eventType: z.enum(["deploy.finished", "deploy.failed"]),
  environment: z.string(),
  scopes: z.array(z.string()).min(1),
});

/** One webhook delivery of a deploy Event. */
export type DeployDelivery = z.input<typeof deliverySchema>;

export const deployEventsPlugin = defineJuniorPlugin({
  manifest: {
    name: DEPLOY_NAMESPACE,
    displayName: "Parity deploys",
    description: "Deploy Events for parity tests",
  },
  events: {
    resourceTypes: [
      {
        type: "deploy",
        supportedEvents: ["deploy.finished", "deploy.failed"],
        matchFields: {
          environment: {
            kind: "string",
            case: "lower",
            description: "lowercase environment, such as prod",
          },
        },
      },
    ],
    events: {
      "deploy.finished": { reach: "all" },
      "deploy.failed": { reach: "all" },
    },
  },
  hooks: {
    routes: (ctx) => [
      {
        path: DEPLOY_ROUTE,
        method: "POST",
        handler: async (request) => {
          const body = deliverySchema.parse(await request.json());
          for (const scope of body.scopes) {
            await ctx.events.publish({
              eventKey: body.key,
              eventType: body.eventType,
              identifier: scope,
              occurredAtMs: Date.now(),
              trustedSummary: `Deploy ${body.key} ${body.eventType}.`,
              data: { environment: body.environment },
            });
          }
          return new Response(null, { status: 202 });
        },
      },
    ],
  },
});

/** The provider delivers a deploy Event, and the runs that it starts end. */
export async function deliverDeploy(
  fixture: {
    pluginRoute: (path: string, body: unknown) => Promise<void>;
    drain: () => Promise<void>;
  },
  delivery: DeployDelivery,
): Promise<void> {
  await fixture.pluginRoute(DEPLOY_ROUTE, delivery);
  await fixture.drain();
}
