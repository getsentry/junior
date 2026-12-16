const allowed = new Set([
  "reply",
  "react",
  "askUserQuestion",
  "startAgent",
  "messageAgent",
  "stopAgent",
  "archiveAgent",
  "listAgents",
  "systemTime",
  "webSearch",
  "webFetch",
  "listWatches",
  "listSpaces",
  "searchThreadEvents",
  "readThreadEvent",
  "searchConversationMessages",
  "slackCanvasRead",
  "slackThreadRead",
  "slackPublicSearch",
  "slackListGetItems",
  "slackChannelListMessages",
  "userLookup",
  "searchInboxItems",
  "reportProgress",
]);

export function leadAllowsTool(name: string): boolean {
  return allowed.has(name);
}
