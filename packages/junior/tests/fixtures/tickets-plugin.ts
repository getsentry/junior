// A plugin whose tool files a ticket and returns the ticket's object card,
// for tests of the cards that post with a reply.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
  type ObjectAnnotation,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

export const WRITES = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: false,
} as const;

export const ticket = {
  kind: "object" as const,
  objectType: "task" as const,
  key: "TICKET-1",
  title: "Rerun filestore",
  url: "https://tickets.example.test/TICKET-1",
};

/** The object as the provider shows it when the card reads it. */
export const objectLinks = [
  {
    objectTypes: ["task" as const],
    filters: [{ host: "tickets.example.test", pathPattern: "/*" }],
    canView: async () => true,
    label: () => "TICKET-1",
    resolve: async (): Promise<ObjectAnnotation> => ({
      ...ticket,
      label: "TICKET-1",
      status: "open",
    }),
  },
];

export const ticketsPlugin = defineJuniorPlugin({
  manifest: {
    name: "tickets",
    displayName: "Tickets",
    description: "Ticket test tools",
  },
  objectLinks,
  hooks: {
    tools: () => ({
      file: definePluginTool({
        exposure: "direct",
        annotations: WRITES,
        outputSchema: pluginToolOutputSchema,
        description: "File a ticket.",
        inputSchema: z.object({}),
        execute: () => ({
          objectAnnotations: [{ ...ticket, action: "created" as const }],
        }),
      }),
    }),
  },
});

/** The reference that a stored reply Message keeps for the ticket's card. */
export const ticketRef = { kind: "object", plugin: "tickets", key: ticket.key };
