// The Inbox tools of the mock MCP server. Each reads the mock dashboard API
// and maps its JSON to the result of the real tool in
// `packages/junior/src/api/mcp/tools`.
import { cursorParam, READ_ONLY, ToolError } from "./mock-mcp-common.mjs";

// The dashboard mock has no reply notice: the Inbox item that a reply in a
// Conversation without a Location adds for its starter (`reply-notice.ts`).
// Its body is the preview of the latest reply.
const REPLY_NOTICE = {
  id: "qa-reply-dashboard-qa",
  kind: "notice",
  status: "open",
  title: "Dashboard QA edge cases",
  body: "I mean the empty, loading, and failed transcript states.",
  assignedToEveryone: false,
  assignees: [{ displayName: "Dashboard User" }],
  canAct: true,
  conversationIds: ["internal:dashboard-qa"],
  createdAt: "2026-08-07T07:00:58.000Z",
  updatedAt: "2026-08-07T07:01:09.000Z",
};

/** Build `searchInboxItems` and `getInboxItem` over the mock dashboard API. */
export function createMockInboxTools({ api, apiFailure, apiJson, origin }) {
  const enc = encodeURIComponent;

  function mcpInboxItem(item) {
    return {
      id: item.id,
      kind: item.kind,
      status: item.status,
      title: item.title,
      body: item.body,
      question: item.request?.question,
      assignees: item.assignedToEveryone
        ? []
        : item.assignees.map((person) => person.displayName ?? person.email),
      canAct: item.canAct,
      // Like `mcpInboxItem`. Each mock item that is not for Everyone names
      // the viewer, so each such open action needs them until they snooze it.
      needsViewer:
        item.status === "open" &&
        item.kind === "action" &&
        !item.assignedToEveryone &&
        !item.snoozedByViewer,
      conversationIds: item.conversationIds,
      // Like `mcpInboxItem`: a subject shows only when it has a web link,
      // and its title comes from the viewer's card of the link.
      subject: item.subject?.url
        ? {
            id: item.subject.id,
            title: item.subject.object?.title,
            url: item.subject.url,
          }
        : undefined,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      url: `${origin}/inbox?item=${enc(item.id)}`,
    };
  }

  return [
    {
      name: "searchInboxItems",
      scope: "inbox_items:read",
      title: "Search inbox items",
      description:
        "Search the open inbox items that you can see. The items that wait on you come first, then the rest, each newest first. An inbox item is a question or notice that waits for a person.",
      annotations: READ_ONLY,
      input: {
        q: {
          type: "string",
          trim: true,
          min: 1,
          max: 200,
          optional: true,
          description: "Words to find in the title or body.",
        },
        conversationId: {
          type: "string",
          min: 1,
          optional: true,
          description: "Return only the items linked to this conversation.",
        },
        needsViewer: {
          type: "boolean",
          optional: true,
          description: "True returns only the items that wait on you.",
        },
        cursor: cursorParam(
          "`nextCursor` from an earlier call with the same search. Returns the next page.",
        ),
        limit: {
          type: "integer",
          min: 1,
          max: 50,
          default: 20,
          description: "Maximum number of items.",
        },
      },
      async run({ conversationId: id, cursor, limit, needsViewer, q }) {
        // The cursor names its search, like the real tool's. It holds the
        // offset of the next page.
        const search = {
          conversationId: id,
          needsViewer: needsViewer || undefined,
          q,
        };
        let offset = 0;
        if (cursor) {
          let payload;
          try {
            payload = JSON.parse(Buffer.from(cursor, "base64url").toString());
          } catch {}
          if (
            !Number.isInteger(payload?.offset) ||
            payload.conversationId !== search.conversationId ||
            payload.needsViewer !== search.needsViewer ||
            payload.q !== search.q
          ) {
            throw new ToolError(
              "The cursor is not from this search. Omit `cursor` to read the first page.",
            );
          }
          offset = payload.offset;
        }
        const query = new URLSearchParams();
        if (id) query.set("conversationId", id);
        const list = await apiJson("GET", `/inbox-items?${query}`);
        const words = q?.toLowerCase();
        const notice =
          !id || REPLY_NOTICE.conversationIds.includes(id)
            ? [REPLY_NOTICE]
            : [];
        // Like `inboxItemNeedsUser`: each mock item that is not for Everyone
        // names the viewer. A snooze does not change the order.
        const waits = (item) =>
          item.status === "open" &&
          item.kind === "action" &&
          !item.assignedToEveryone;
        const items = [...list.items, ...notice]
          .filter(
            (item) =>
              item.status === "open" &&
              (!needsViewer || mcpInboxItem(item).needsViewer) &&
              (!words ||
                `${item.title}\n${item.body}`.toLowerCase().includes(words)),
          )
          .sort(
            (a, b) =>
              Number(waits(b)) - Number(waits(a)) ||
              b.createdAt.localeCompare(a.createdAt),
          );
        const next = offset + limit;
        return {
          items: items.slice(offset, next).map(mcpInboxItem),
          ...(items.length > next
            ? {
                nextCursor: Buffer.from(
                  JSON.stringify({ ...search, offset: next }),
                ).toString("base64url"),
              }
            : undefined),
        };
      },
    },
    {
      name: "getInboxItem",
      scope: "inbox_items:read",
      title: "Get inbox item",
      description: "Get one inbox item, open or closed.",
      annotations: READ_ONLY,
      input: {
        id: {
          type: "string",
          min: 1,
          description: "Inbox item id from searchInboxItems.",
        },
      },
      async run({ id }) {
        if (id === REPLY_NOTICE.id) return { item: mcpInboxItem(REPLY_NOTICE) };
        const result = await api("GET", `/inbox-items/${enc(id)}`);
        if (result.status === 404) {
          throw new ToolError("Inbox item not found.");
        }
        if (!result.ok) throw apiFailure(result);
        return { item: mcpInboxItem(result.json) };
      },
    },
  ];
}
