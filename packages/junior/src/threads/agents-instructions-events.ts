import type { ThreadsContext } from "@/threads/context";
import {
  agentsInstructionsUpdatedContentSchema,
  agentsInstructionsUpdatedEvent,
} from "@/threads/structured-events";
import { JUNIOR_NATIVE_EVENT_NAMESPACE } from "@/core/history/host-event-types";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";

type AgentsInstructionsTransitionArgs = {
  threadId: string;
  instructions?: RepositoryInstructions | undefined;
  turnId: string;
};

type AgentsEventContent = {
  action: "loaded" | "replaced" | "cleared";
  directory?: string;
  fingerprint: string;
};

async function loadAgentsEvent(
  app: Pick<ThreadsContext, "stores">,
  threadId: string,
): Promise<
  | {
      content: AgentsEventContent;
      seq: number;
    }
  | undefined
> {
  const event = await app.stores.events.loadLatestStructuredEvent(
    threadId,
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

export async function recordAgentsInstructionsUpdated(
  app: Pick<ThreadsContext, "stores">,
  args: AgentsInstructionsTransitionArgs,
): Promise<void> {
  const previous = await loadAgentsEvent(app, args.threadId);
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
  await app.stores.events.append(args.threadId, [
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
