import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";

export function rateLimitSlackPosts(text: string): { tries: () => number } {
  let tries = 0;
  mswServer.use(
    http.post("https://slack.com/api/chat.postMessage", async ({ request }) => {
      if ((await postedText(request)) !== text) {
        return undefined;
      }
      tries += 1;
      return new HttpResponse("rate limited", {
        status: 429,
        headers: { "retry-after": "0" },
      });
    }),
  );
  return { tries: () => tries };
}

export async function postedText(request: Request): Promise<unknown> {
  const body = await request.clone().text();
  const contentType = request.headers.get("content-type") ?? "";
  return contentType.includes("application/json")
    ? (JSON.parse(body) as { text?: unknown }).text
    : new URLSearchParams(body).get("text");
}
