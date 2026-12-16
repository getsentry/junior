// Filter before the model and catalog split so executeTool cannot reach
// a hidden write. Plugins declare their own read and Sandbox requirements.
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

/** Whether a core tool can coordinate work or read without a Sandbox. */
export function leadAllowsTool(name: string): boolean {
  return allowed.has(name);
}
