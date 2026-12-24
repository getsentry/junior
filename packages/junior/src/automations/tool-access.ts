import type { BaseContext } from "@/base-context";
import { automationSkillNameSchema } from "@/db/automation-task";
import type { Identity, User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { automationListQuerySchema } from "@/automations/schema";
import { isUserActor, type UserActor } from "@/chat/actor";
import { getSlackToolContext } from "@/chat/tool-runtime/slack-context";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { destinationFilterValue, type AutomationDestination } from "./creator";
import type { Viewer } from "@/operations/viewer";
import { requireAutomationCreator, type AutomationCreator } from "./create";
import { resolveViewerTaskCandidate, type TaskCandidate } from "./read";

type ResolvedActor = { identity: Identity; user?: User };

export interface AutomationToolContext {
  threadId: string;
  actor?: UserActor;
  destination?: AutomationDestination;
  titleModelId: string;
  visibility?: "public" | "private";
  now?: () => number;
  users: { resolveActor(): Promise<ResolvedActor | undefined> };
  userText?: string;
}

export interface AutomationToolCaller {
  actor: UserActor;
  resolved?: ResolvedActor;
  viewer: Viewer;
}

function personActor(
  context: Pick<ToolRuntimeContext, "actor" | "source">,
): UserActor | undefined {
  const { actor, source } = context;
  if (!isUserActor(actor) || actor.platform !== source.kind) return undefined;
  const otherWorkspace =
    actor.platform === "slack" &&
    source.kind === "slack" &&
    actor.teamId !== source.teamId;
  return otherWorkspace ? undefined : actor;
}

export function automationToolsDisabledReason(
  context: Pick<ToolRuntimeContext, "actor" | "source">,
): string | undefined {
  return personActor(context)
    ? undefined
    : "It needs a Turn that a person started.";
}

export function automationToolContext(
  context: ToolRuntimeContext,
): AutomationToolContext {
  const actor = personActor(context);
  /*
   * TODO(dcramer): Read `context.location` directly after every Thread that
   * came from Slack has a stored Location.
   */
  const location = getSlackToolContext(context);
  const { source } = context;
  return {
    threadId: context.threadId,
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
      identities: [actorAccount(actor), ...storedIdentities(resolved)],
      ...(context.destination ? { location: context.destination } : undefined),
    },
  };
}

export async function automationToolViewer(
  context: ToolRuntimeContext,
): Promise<Viewer> {
  return (await requireToolCaller(automationToolContext(context))).viewer;
}

export function requireToolDestination(
  context: Pick<AutomationToolContext, "destination">,
): AutomationDestination {
  if (!context.destination) {
    throw new ToolInputError(
      "This Thread has no channel or DM that an Automation can deliver to. Set destination to a public Slack channel, or ask from the Slack channel or DM where it should deliver.",
    );
  }
  return context.destination;
}

export function requireToolCreator(
  caller: AutomationToolCaller,
  destination: AutomationDestination,
  kind: TaskCandidate["kind"],
): AutomationCreator {
  const { actor, resolved } = caller;
  return requireAutomationCreator(
    [...(resolved ? [resolved.identity] : []), ...storedIdentities(resolved)],
    destination,
    kind,
    { fullName: actor.fullName, userName: actor.userName },
  );
}

const NOT_FOUND =
  "Automation was not found. Use searchAutomations to find its id. Automations in private channels and DMs can be managed only from there or by their creator.";

export async function requireToolAutomation(
  app: Pick<BaseContext, "sql">,
  caller: Pick<AutomationToolCaller, "viewer">,
  id: string,
): Promise<TaskCandidate> {
  const candidate = await resolveViewerTaskCandidate(app, caller.viewer, id);
  if (!candidate) throw new ToolInputError(NOT_FOUND);
  return candidate;
}

const MAX_SEARCHED_AUTOMATIONS = 50;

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

export function agentAutomationQuery(
  context: Pick<AutomationToolContext, "destination">,
  input: z.output<typeof automationSearchInputSchema>,
): z.input<typeof automationListQuerySchema> {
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
  return {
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
  };
}
