import { createHash } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { elicitationAcceptedSchema } from "./schema";
import type { WebAuthorizationCard } from "@/threads/web-authorization";

const SIGN_IN_ELICITATION_ID =
  /^sign-in:([a-f0-9]{64}):.+:(local:acp:[a-f0-9]{32})$/;

function linkHash(link: WebAuthorizationCard): string {
  return createHash("sha256").update(link.authorizationUrl).digest("hex");
}

export function signInElicitationAnswer(response: acp.AnyResponse):
  | {
      accepted: boolean;
      answers: (link: WebAuthorizationCard) => boolean;
      sessionId: string;
    }
  | undefined {
  const [, hash, sessionId] =
    typeof response.id === "string"
      ? (SIGN_IN_ELICITATION_ID.exec(response.id) ?? [])
      : [];
  if (!hash || !sessionId) return undefined;
  return {
    accepted: elicitationAcceptedSchema.safeParse(response).success,
    answers: (link) => linkHash(link) === hash,
    sessionId,
  };
}

export function signInUpdates(args: {
  links: WebAuthorizationCard[];
  open: readonly string[];
  sessionId: string;
  turnId: string;
}): { messages: acp.AnyMessage[]; open: string[] } {
  const { sessionId, turnId } = args;
  const links = new Map(
    args.links.map((link) => [
      `sign-in:${linkHash(link)}:${turnId}:${sessionId}`,
      link,
    ]),
  );
  const messages: acp.AnyMessage[] = args.open
    .filter((elicitationId) => !links.has(elicitationId))
    .map((elicitationId) => ({
      jsonrpc: "2.0",
      method: acp.methods.client.elicitation.complete,
      params: { elicitationId },
    }));
  for (const [elicitationId, link] of links) {
    if (args.open.includes(elicitationId)) continue;
    messages.push(
      {
        jsonrpc: "2.0",
        method: acp.methods.client.session.update,
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: `${link.label} to continue. ${link.completionText}`,
            },
            messageId: elicitationId,
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: elicitationId,
        method: acp.methods.client.elicitation.create,
        params: {
          elicitationId,
          message: link.label,
          mode: "url",
          sessionId,
          url: link.authorizationUrl,
        } satisfies acp.CreateElicitationRequest,
      },
    );
  }
  return { messages, open: [...links.keys()] };
}
