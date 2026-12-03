// Main's Slack Turn answers an explicit "set the default repo" request
// before its agent runs, and starts no agent Turn
// (`chat/providers/slack/turn.ts:641`). Core ingress does the same, and
// saves the request and the answer, which the next Turn's thread context
// shows, as main's does.
import { Message } from "chat";
import {
  destinationSchema,
  type Actor,
  type Source,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { isUserActor } from "@/chat/actor";
import { settleProcessingReaction } from "@/chat/providers/slack/processing-reaction";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import { bindMessageActorIdentity } from "@/chat/services/message-actor-identity";
import { maybeApplyProviderDefaultConfigRequest } from "@/chat/services/provider-default-config";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import type { InboundMessage } from "@/chat/task-execution/state";
import { parseSlackMetadata } from "@/chat/task-execution/slack-metadata";
import type { TurnDestination } from "@/db/schema/turn-inbox";
import {
  compat__hasProviderDefaultRequest,
  compat__saveProviderDefaultAnswer,
} from "./compat__provider-default-messages";

/** The facts of the input that ingress read, which the answer needs. */
type RequestFacts = {
  actor: Actor;
  destination: TurnDestination | null;
  slackReceipt?: true | undefined;
  source: Source;
  text: string;
};

/**
 * Answers a Slack message that explicitly sets a provider default, as main's
 * Slack Turn does: it sets the channel's value, posts the answer, saves both
 * Messages, and removes the processing reaction. Returns whether it did, so
 * ingress appends no input for it.
 */
export async function answerProviderDefaultConfig(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  message: InboundMessage,
  facts: RequestFacts,
): Promise<boolean> {
  // Only a Slack message that ingress saved has Slack metadata.
  const saved = parseSlackMetadata(message.input.metadata);
  const destination = destinationSchema.safeParse(facts.destination).data;
  if (!saved || destination?.platform !== "slack") return false;
  const answer = await maybeApplyProviderDefaultConfigRequest({
    locationConfiguration: getLocationConfigurationService(app, destination),
    actorId: isUserActor(facts.actor) ? facts.actor.userId : undefined,
    text: facts.text,
  });
  if (!answer) return false;
  const request = Message.fromJSON(saved.message);
  // As main's Slack Turn, the saved Message names its author's profile.
  if (isUserActor(facts.actor)) bindMessageActorIdentity(request, facts.actor);
  const { conversationId } = message;
  // A redelivery of a request that ingress answered posts nothing again.
  if (
    !(await compat__hasProviderDefaultRequest(app, conversationId, request))
  ) {
    await sendSlackReply(app, {
      ...resolveSlackReplyTarget({ destination, source: facts.source }),
      conversationId,
      text: answer.text,
    });
    await compat__saveProviderDefaultAnswer(app, {
      conversationId,
      request,
      requestText: facts.text,
      answerText: answer.text,
    });
  }
  const timestamp = parseSlackMessageTs(
    facts.source.kind === "slack" ? facts.source.messageTs : undefined,
  );
  if (facts.slackReceipt && timestamp) {
    await settleProcessingReaction(app, {
      channelId: destination.channelId,
      timestamp,
      outcome: "stopped",
    });
  }
  return true;
}
