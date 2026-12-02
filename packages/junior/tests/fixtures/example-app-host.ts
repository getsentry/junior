// Node runs this file in its own process, so it uses no path aliases or
// non-erasable TypeScript. It loads the example app's entry point the way a
// host does and sends the parent the response to each request.
// `initSentry()` in the entry point sets up Sentry and logging once per
// process, so it cannot run in a test worker that already set them up.
import { pathToFileURL } from "node:url";

const [entry, requests] = process.argv.slice(2);
if (!entry || !requests || !process.send) {
  throw new Error("Usage: fork example-app-host.ts <entry> <requests JSON>");
}

const { default: app } = await import(pathToFileURL(entry).href);
const responses = await Promise.all(
  JSON.parse(requests).map(async (init: RequestInit & { url: string }) => {
    const response = await app.fetch(new Request(init.url, init));
    return { status: response.status, text: await response.text() };
  }),
);
process.send(responses);
