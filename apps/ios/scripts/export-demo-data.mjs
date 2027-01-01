import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const server = process.env["JUNIOR_IOS_SERVER"] ?? "http://127.0.0.1:4317";
const DEMO_ORIGIN = "https://demo.junior.invalid";
const FIXTURE_NOW = "2026-08-07T12:00:00.000Z";
const output = fileURLToPath(
  new URL(
    "../Packages/JuniorKit/Sources/JuniorKit/Demo/demo-data.json",
    import.meta.url,
  ),
);

async function get(path, query = {}) {
  const url = new URL(`/api${path}`, server);
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  const response = await fetch(url, {
    headers: { authorization: "Bearer mock-access-token" },
  });
  const body = await response.json();
  if (response.status >= 500) throw new Error(`${path}: ${body.error}`);
  return response.ok ? body : undefined;
}

const enc = encodeURIComponent;

async function allMessages(threadId) {
  const messages = [];
  let before;
  do {
    const page = await get(`/threads/${enc(threadId)}/messages`, {
      limit: 50,
      before,
    });
    messages.unshift(...page.messages);
    before = page.nextCursor;
  } while (before);
  return messages;
}

async function thread(threadId, listed) {
  const state = await get(`/threads/${enc(threadId)}/state`);
  if (!state) return undefined;
  return {
    thread: state.thread,
    messages: await allMessages(threadId),
    linkedWork: state.linkedWork,
    pendingMessages: state.pendingMessages,
    authorization: state.authorization,
    listed,
    spaceId: spaceIds.get(threadId),
  };
}

const feed = [
  ...(await get("/threads")).threads,
  ...(await get("/threads", { status: "archived" })).threads,
].filter(({ threadId }) => !threadId.startsWith("internal:history-"));

const { spaces } = await get("/spaces");
const spaceIds = new Map();
for (const { id } of spaces) {
  const list = await get("/threads", { spaceId: id });
  for (const { threadId } of list.threads) spaceIds.set(threadId, id);
}

const { items: inboxItems } = await get("/inbox-items", { limit: 50 });
const automations = [];
for (let page = 1; ; page++) {
  const list = await get("/automations", { page });
  for (const { id } of list.automations) {
    const { executions } = await get(`/automations/${enc(id)}/executions`);
    automations.push({
      automation: await get(`/automations/${enc(id)}`),
      runs: executions.slice(0, 10),
    });
  }
  if (list.automations.length === 0 || automations.length >= list.total) break;
}

const listed = new Set([
  ...feed.map(({ threadId }) => threadId),
  ...spaceIds.keys(),
]);
const linked = new Set([
  ...spaces.map(({ rootThreadId }) => rootThreadId),
  ...inboxItems.flatMap(({ threadIds }) => threadIds),
  ...automations.flatMap(({ automation, runs }) => [
    automation.lastThreadId,
    ...runs.map(({ threadId }) => threadId),
  ]),
]);
const threads = [];
for (const id of listed) threads.push(await thread(id, true));
for (const id of linked) {
  if (!id || listed.has(id)) continue;
  const found = await thread(id, false);
  if (found) threads.push(found);
}

const data = {
  now: FIXTURE_NOW,
  threads: threads,
  inboxItems,
  automations,
  spaces,
};
const json = JSON.stringify(data, null, 2).replaceAll(server, DEMO_ORIGIN);
await writeFile(output, `${json}\n`);
console.log(
  `Wrote ${threads.length} threads, ${inboxItems.length} inbox items, and ${automations.length} automations to ${output}`,
);
