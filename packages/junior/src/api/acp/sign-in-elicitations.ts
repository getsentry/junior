import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import { elicitationAcceptedSchema } from "./schema";
import type { WebAuthorizationCard } from "@/threads/web-authorization";

const SIGN_IN_ELICITATION_ID =
  /^sign-in:[0-9a-f-]{36}:(local:acp:[a-f0-9]{32})$/;

export function signInElicitationAnswer(
  response: acp.AnyResponse,
): { sessionId: string; accepted: boolean } | undefined {
  const sessionId =
    typeof response.id === "string"
      ? SIGN_IN_ELICITATION_ID.exec(response.id)?.[1]
      : undefined;
  if (!sessionId) return undefined;
  return {
    sessionId,
    accepted: elicitationAcceptedSchema.safeParse(response).success,
  };
}

export function signInElicitations(
  sessionId: string,
): (links: WebAuthorizationCard[]) => acp.AnyMessage[] {
  const open = new Map<string, string>();
  return (links) => {
    const urls = new Set(links.map((link) => link.authorizationUrl));
    const messages: acp.AnyMessage[] = [];
    for (const [url, elicitationId] of open) {
      if (urls.has(url)) continue;
      open.delete(url);
      messages.push({
        jsonrpc: "2.0",
        method: acp.methods.client.elicitation.complete,
        params: { elicitationId },
      });
    }
    for (const link of links) {
      if (open.has(link.authorizationUrl)) continue;
      const elicitationId = `sign-in:${randomUUID()}:${sessionId}`;
      open.set(link.authorizationUrl, elicitationId);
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
    return messages;
  };
}
