/** Records AGENTS.md bootstrap transitions as host transcript metadata. */
import type { AppContext } from "@/app/context-types";
import {
  agentsInstructionsUpdatedContentSchema,
  agentsInstructionsUpdatedEvent,
  JUNIOR_NATIVE_EVENT_NAMESPACE,
} from "@/chat/conversations/structured-events";
import type { RepositoryInstructions } from "@/chat/repository-instructions";

type AgentsInstructionsTransitionArgs = {
  conversationId: string;
  instructions?: RepositoryInstructions | undefined;
  turnId: string;
};

type AgentsEventContent = {
  action: "loaded" | "replaced" | "cleared";
  directory?: string;
  fingerprint: string;
};

async function loadAgentsEvent(
  app: Pick<AppContext, "stores">,
  conversationId: string,
): Promise<
  | {
      content: AgentsEventContent;
      seq: number;
    }
  | undefined
> {
  const event = await app.stores.events.loadLatestStructuredEvent(
    conversationId,
    JUNIOR_NATIVE_EVENT_NAMESPACE,
    agentsInstructionsUpdatedEvent.eventName,
  );
  if (!event || event.data.type !== "structured_event") return undefined;
  return {
    content: agentsInstructionsUpdatedContentSchema.parse(event.data.content),
    seq: event.seq,
  };
}

function agentsInstructionsIdempotencyKey(args: {
  action: "loaded" | "replaced" | "cleared";
  fingerprint: string;
  previousSeq?: number | undefined;
  turnId: string;
}): string {
  const previous = args.previousSeq ?? "none";
  return (
    `native:${JUNIOR_NATIVE_EVENT_NAMESPACE}:agents_instructions_updated:` +
    `${args.turnId}:${args.action}:${previous}->${args.fingerprint}`
  );
}

/** Record one AGENTS.md bootstrap transition as host transcript metadata. */
export async function recordAgentsInstructionsUpdated(
  app: Pick<AppContext, "stores">,
  args: AgentsInstructionsTransitionArgs,
): Promise<void> {
  const previous = await loadAgentsEvent(app, args.conversationId);
  const instructions = args.instructions;
  if (
    previous &&
    ((!instructions && previous.content.action === "cleared") ||
      (instructions &&
        previous.content.action !== "cleared" &&
        previous.content.fingerprint === instructions.fingerprint &&
        previous.content.directory === instructions.directory))
  ) {
    return;
  }
  const action = !instructions
    ? "cleared"
    : previous && previous.content.action !== "cleared"
      ? "replaced"
      : "loaded";
  const fingerprint = instructions?.fingerprint ?? "cleared";
  const content = agentsInstructionsUpdatedEvent.parse({
    action,
    fingerprint,
    sources: instructions?.sources ?? [],
    ...(instructions ? { directory: instructions.directory } : undefined),
    ...(instructions
      ? { textBytes: Buffer.byteLength(instructions.text, "utf8") }
      : undefined),
  });
  await app.stores.events.append(args.conversationId, [
    {
      createdAtMs: Date.now(),
      idempotencyKey: agentsInstructionsIdempotencyKey({
        action,
        fingerprint,
        previousSeq: previous?.seq,
        turnId: args.turnId,
      }),
      data: {
        type: "structured_event",
        namespace: JUNIOR_NATIVE_EVENT_NAMESPACE,
        name: agentsInstructionsUpdatedEvent.eventName,
        version: agentsInstructionsUpdatedEvent.version,
        turnId: args.turnId,
        content,
      },
    },
  ]);
}
