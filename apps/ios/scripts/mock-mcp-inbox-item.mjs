// The mock's MCP view of one Inbox item, like
// `packages/junior/src/api/mcp/inbox-item.ts`. It maps an item of the mock
// dashboard API.

/** Map a mock dashboard Inbox item to its MCP view. */
export function mcpInboxItem(item, origin) {
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    body: item.body,
    // Only a request with fields asks, and a request with no shared question
    // reads its fields (`userInputQuestionText`).
    question: item.request?.fields
      ? (item.request.question ??
        item.request.fields
          .map((field) => field.description ?? field.label)
          .join("\n\n"))
      : undefined,
    assignees: item.assignedToEveryone
      ? []
      : item.assignees.map((person) => person.displayName ?? person.email),
    canAct: item.canAct,
    // Each mock item that is not for Everyone names the viewer, so each such
    // open action needs them until they snooze it.
    needsViewer:
      item.status === "open" &&
      item.kind === "action" &&
      !item.assignedToEveryone &&
      !item.snoozedByViewer,
    conversationIds: item.conversationIds,
    // A subject shows only when it has a web link, and its title comes from
    // the viewer's card of the link.
    subject: item.subject?.url
      ? {
          id: item.subject.id,
          title: item.subject.object?.title,
          url: item.subject.url,
        }
      : undefined,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    url: `${origin}/inbox?item=${encodeURIComponent(item.id)}`,
  };
}
