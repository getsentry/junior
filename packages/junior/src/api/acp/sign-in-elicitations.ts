import { randomUUID } from "node:crypto";
import * as acp from "@agentclientprotocol/sdk";
import type { WebAuthorizationCard } from "@/threads/web-authorization";

export function signInElicitations(args: {
  sessionId: string;
  turnId: string;
}): (links: WebAuthorizationCard[]) => acp.AnyMessage[] {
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
      const elicitationId = randomUUID();
      open.set(link.authorizationUrl, elicitationId);
      messages.push(
        {
          jsonrpc: "2.0",
          method: acp.methods.client.session.update,
          params: {
            sessionId: args.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: {
                type: "text",
                text: `${link.label} to continue. ${link.completionText}`,
              },
              messageId: `${args.turnId}:sign-in:${elicitationId}`,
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
            sessionId: args.sessionId,
            url: link.authorizationUrl,
          } satisfies acp.CreateElicitationRequest,
        },
      );
    }
    return messages;
  };
}
