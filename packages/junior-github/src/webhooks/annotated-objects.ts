/**
 * Keep Junior's records of the pull requests and issues that Annotations
 * name, so their cards show the current state on a page load. Junior adds a
 * record only for an annotated object, so a webhook about any other object
 * changes nothing.
 */
import type {
  PluginCodeChanges,
  PluginTickets,
} from "@sentry/junior-plugin-api";
import * as z from "zod";

const date = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value));
const repositorySchema = z.object({
  full_name: z.string().min(1),
  id: z.number().int().positive(),
});
const objectFields = {
  closed_at: date.nullable().optional(),
  created_at: date,
  id: z.number().int().positive(),
  number: z.number().int().positive(),
  state: z.enum(["closed", "open"]),
  title: z.string(),
  updated_at: date,
};
const pullRequestEventSchema = z.object({
  pull_request: z.object({
    ...objectFields,
    draft: z.boolean().optional(),
    merged: z.boolean().optional(),
    merged_at: date.nullable().optional(),
  }),
  repository: repositorySchema,
});
const issueEventSchema = z.object({
  action: z.string().optional(),
  issue: z.object(objectFields),
});

/**
 * Record the state that a `pull_request` or `issues` webhook carries. Call
 * it before Junior marks the annotated Conversations as changed, so their
 * pages read the new state.
 */
export async function recordGitHubAnnotatedObject(args: {
  body: unknown;
  codeChanges: PluginCodeChanges;
  eventName: string;
  tickets: PluginTickets;
}): Promise<void> {
  if (args.eventName === "pull_request") {
    const event = pullRequestEventSchema.safeParse(args.body).data;
    if (!event) return;
    const pull = event.pull_request;
    await args.codeChanges.recordAnnotated({
      ...(pull.closed_at ? { closedAt: pull.closed_at } : undefined),
      ...(pull.draft === undefined ? undefined : { draft: pull.draft }),
      ...(pull.merged_at ? { mergedAt: pull.merged_at } : undefined),
      number: pull.number,
      openedAt: pull.created_at,
      providerId: String(pull.id),
      repository: {
        name: event.repository.full_name,
        providerId: String(event.repository.id),
      },
      state: pull.merged || pull.merged_at ? "merged" : pull.state,
      ...(pull.title ? { title: pull.title } : undefined),
      updatedAt: pull.updated_at,
    });
    return;
  }
  if (args.eventName === "issues") {
    const event = issueEventSchema.safeParse(args.body).data;
    if (!event) return;
    const { issue } = event;
    if (event.action === "deleted") {
      await args.tickets.remove(String(issue.id));
      return;
    }
    await args.tickets.recordAnnotated({
      ...(issue.closed_at ? { closedAt: issue.closed_at } : undefined),
      openedAt: issue.created_at,
      providerId: String(issue.id),
      state: issue.state,
      ...(issue.title ? { title: issue.title } : undefined),
      updatedAt: issue.updated_at,
    });
  }
}
