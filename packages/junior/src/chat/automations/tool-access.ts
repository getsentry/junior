/** Automation access for the Automation tools. */
import type { AppContext } from "@/app/context-types";
import { automationSkillNameSchema } from "@/chat/automations/task";
import type { Identity, User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { automationListQuerySchema } from "@/api/schema/automation";
import { isUserActor, type UserActor } from "@/chat/actor";
import { sanitizeScheduledAutomationPrincipal } from "@/chat/scheduled-automations/identity";
import type { ScheduledAutomationPrincipal } from "@/chat/scheduled-automations/types";
import { getSlackToolContext } from "@/chat/slack/tool-support/context";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  destinationFilterValue,
  type AutomationDestination,
  type AutomationViewer,
} from "./creator";
import { readAutomationCollection } from "./collection";
import { deleteAutomation } from "./edit";
import {
  readTaskCandidates,
  resolveViewerTaskCandidate,
  type TaskCandidate,
} from "./read";

type ResolvedActor = { identity: Identity; user?: User };

/** The person and the Conversation of one Automation tool call. */
export interface AutomationToolContext {
  conversationId: string;
  /** The person who started this Turn. Unset when no person started it. */
  actor?: UserActor;
  /**
   * Destination of the Conversation Location. Unset when the Conversation has
   * no Location that an Automation can deliver to.
   */
  destination?: AutomationDestination;
  /** The model that writes a title when the input has none. */
  titleModelId: string;
  /** Conversation visibility. A new or moved Automation stores it. */
  visibility?: "public" | "private";
  now?: () => number;
  users: { resolveActor(): Promise<ResolvedActor | undefined> };
  userText?: string;
}

/** The person who calls an Automation tool, with what they can manage. */
export interface AutomationToolCaller {
  actor: UserActor;
  resolved?: ResolvedActor;
  viewer: AutomationViewer;
}

/**
 * Return the Actor when that person started this Turn from any surface.
 * Automation runs, Events, plugin dispatch, and parent messages act for no
 * person, so they cannot manage Automations.
 */
function personActor(context: ToolRuntimeContext): UserActor | undefined {
  const { actor, source } = context;
  if (!isUserActor(actor) || actor.platform !== source.kind) return undefined;
  const otherWorkspace =
    actor.platform === "slack" &&
    source.kind === "slack" &&
    actor.teamId !== source.teamId;
  return otherWorkspace ? undefined : actor;
}

/** Disable reason for the Automation tools in a Turn that no person started. */
export function automationToolsDisabledReason(
  context: ToolRuntimeContext,
): string | undefined {
  return personActor(context)
    ? undefined
    : "It needs a Turn that a person started.";
}

/**
 * Build the Automation tool context for this Turn. Automations deliver to a
 * channel or DM, so a thread Location gives its channel.
 */
export function automationToolContext(
  context: ToolRuntimeContext,
): AutomationToolContext {
  const actor = personActor(context);
  // TODO(dcramer): Read `context.location` directly after every Conversation
  // that came from Slack has a stored Location.
  const location = getSlackToolContext(context);
  const { source } = context;
  return {
    conversationId: context.conversationId,
    ...(actor ? { actor } : undefined),
    ...(location
      ? {
          destination: {
            platform: "slack",
            teamId: location.teamId,
            channelId: location.locationChannelId,
          },
        }
      : undefined),
    titleModelId: context.app.config.bot.fastModelId,
    ...("visibility" in source ? { visibility: source.visibility } : undefined),
    users: {
      resolveActor: context.resolveActorIdentity ?? (async () => undefined),
    },
    ...(context.userText ? { userText: context.userText } : undefined),
  };
}

/** The account of the Actor. It counts also when no Identity is stored. */
function actorAccount(actor: UserActor) {
  return {
    provider: actor.platform,
    providerSubjectId: actor.userId,
    ...(actor.platform === "slack"
      ? { providerTenantId: actor.teamId }
      : undefined),
    ...(actor.fullName ? { displayName: actor.fullName } : undefined),
    ...(actor.userName ? { handle: actor.userName } : undefined),
  };
}

function storedIdentities(resolved: ResolvedActor | undefined): Identity[] {
  return resolved?.user?.identities ?? (resolved ? [resolved.identity] : []);
}

/**
 * Resolve the person who calls an Automation tool. They manage Automations
 * with the dashboard rule, and also the Automations that deliver to the
 * Location of this Conversation.
 */
export async function requireToolCaller(
  context: AutomationToolContext,
): Promise<AutomationToolCaller> {
  const actor = context.actor;
  if (!actor || actor.userId.trim().toLowerCase() === "unknown") {
    throw new ToolInputError(
      "Automation tools need a Turn that a person started. No change to the call can fix this in this Turn.",
    );
  }
  const resolved = await context.users.resolveActor();
  return {
    actor,
    ...(resolved ? { resolved } : undefined),
    viewer: {
      // The Actor account comes first. It has the name that the person uses
      // now, which an edit records and checks in the instruction.
      identities: [actorAccount(actor), ...storedIdentities(resolved)],
      ...(context.destination ? { location: context.destination } : undefined),
    },
  };
}

/** Require the Destination of this Conversation for a new or moved Automation. */
export function requireToolDestination(
  context: AutomationToolContext,
): AutomationDestination {
  if (!context.destination) {
    throw new ToolInputError(
      "This Conversation has no channel or DM that an Automation can deliver to. Set destination to a public Slack channel, or ask from the Slack channel or DM where it should deliver.",
    );
  }
  return context.destination;
}

/**
 * Return the creator of a new Automation. It is the caller's stored Identity
 * in the provider and workspace of the Destination, because the Automation
 * stores its creator as an account there.
 */
export function requireToolCreator(
  caller: AutomationToolCaller,
  destination: AutomationDestination,
  kind: TaskCandidate["kind"],
): { identity: Identity; createdBy: ScheduledAutomationPrincipal } {
  const matches = (identity: Identity) =>
    identity.provider === destination.platform &&
    identity.providerTenantId === destination.teamId;
  const identity = [
    caller.resolved?.identity,
    ...storedIdentities(caller.resolved),
  ].find((candidate) => candidate && matches(candidate));
  if (!identity) {
    throw new ToolInputError(
      `${kind === "scheduled" ? "Scheduled" : "Event"} automation creator identity is unavailable: the person has no account in the workspace of the destination. No change to the call can fix this in this Turn.`,
    );
  }
  const { actor } = caller;
  const fullName = actor.fullName ?? identity.displayName;
  const userName = actor.userName ?? identity.handle;
  return {
    identity,
    createdBy: sanitizeScheduledAutomationPrincipal({
      slackUserId: identity.providerSubjectId,
      ...(fullName ? { fullName } : undefined),
      ...(userName ? { userName } : undefined),
    }),
  };
}

const NOT_FOUND =
  "Automation was not found. Use searchAutomations to find its id. Automations in private channels and DMs can be managed only from there or by their creator.";

/** Load one Automation that the tool caller can manage. */
export async function requireToolAutomation(
  app: Pick<AppContext, "sql">,
  caller: AutomationToolCaller,
  id: string,
): Promise<TaskCandidate> {
  const candidate = await resolveViewerTaskCandidate(app, caller.viewer, id);
  if (!candidate) throw new ToolInputError(NOT_FOUND);
  return candidate;
}

/** Delete an Automation for a tool. */
export async function deleteToolAutomation(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  current: TaskCandidate,
): Promise<TaskCandidate> {
  const deleted = await deleteAutomation(app, current);
  if (!deleted) throw new ToolInputError(NOT_FOUND);
  return deleted;
}

const MAX_SEARCHED_AUTOMATIONS = 50;

/** Model-facing input of the Automation search tool. */
export const automationSearchInputSchema = z
  .object({
    type: z
      .enum(["scheduled", "event"])
      .nullable()
      .describe(
        "scheduled: only automations with a schedule. event: only automations that run on events. Omit to find both.",
      )
      .optional(),
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .nullable()
      .describe(
        "Text in the title, instruction, or skill name, an automation ID, or a dashboard URL.",
      )
      .optional(),
    scope: z
      .enum(["all", "current_conversation", "mine", "public", "attention"])
      .nullable()
      .describe(
        "Set only when the user limits the search: current_conversation (delivers here), mine (requester created it), public (public channel), or attention (blocked, unavailable trigger, or failed last run).",
      )
      .optional(),
    state: z
      .enum(["active", "blocked", "paused", "completed", "unavailable"])
      .nullable()
      .describe(
        "Only automations in this state. unavailable: an event automation whose trigger a plugin no longer supports. Omit to find every state.",
      )
      .optional(),
    destination: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .nullable()
      .describe(
        "Limit results to automations that deliver to this destination. Use destination.id from an earlier result.",
      )
      .optional(),
    skill: automationSkillNameSchema
      .nullable()
      .describe("Only automations that run this skill, by exact name.")
      .optional(),
  })
  .strict();

/**
 * Search Automations with the dashboard Automations search, as the tool
 * caller sees them. Returns them in search order.
 */
export async function searchToolAutomations(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  context: AutomationToolContext,
  caller: AutomationToolCaller,
  input: z.output<typeof automationSearchInputSchema>,
): Promise<{ automations: TaskCandidate[]; truncated: boolean }> {
  let destination = input.destination ?? undefined;
  if (input.scope === "current_conversation") {
    const here = destinationFilterValue(requireToolDestination(context));
    if (destination && destination !== here) {
      throw new ToolInputError(
        'Use scope "current_conversation" or destination, not both.',
      );
    }
    destination = here;
  }
  const { rows, total } = await readAutomationCollection(
    app,
    caller.viewer,
    automationListQuerySchema.parse({
      q: input.query ?? undefined,
      scope:
        input.scope === "mine" ||
        input.scope === "public" ||
        input.scope === "attention"
          ? input.scope
          : "all",
      type: input.type ?? "all",
      state: input.state ?? "all",
      destination,
      skill: input.skill ?? undefined,
      pageSize: MAX_SEARCHED_AUTOMATIONS,
    }),
  );
  return {
    automations: await readTaskCandidates(
      app,
      caller.viewer,
      rows.map((row) => row.id),
    ),
    truncated: total > rows.length,
  };
}
