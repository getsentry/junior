import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { usersInfoOk, usersLookupByEmailOk } from "./slack/factories/api";

export const REVIEWER = { id: 2002, login: "reviewer" };
export const SLACK_REVIEWER = {
  userId: "U0REVIEWER",
  email: "reviewer@example.com",
  realName: "Robin Reviewer",
};

export function serveSlackReviewer() {
  mswServer.use(
    http.all("https://slack.com/api/users.info", async ({ request }) =>
      HttpResponse.json(
        usersInfoOk(
          `${request.url} ${await request.text()}`.includes(
            SLACK_REVIEWER.userId,
          )
            ? SLACK_REVIEWER
            : {},
        ),
      ),
    ),
    http.all("https://slack.com/api/users.lookupByEmail", async ({ request }) =>
      HttpResponse.json(
        `${request.url} ${await request.text()}`.includes(
          encodeURIComponent(SLACK_REVIEWER.email),
        )
          ? usersLookupByEmailOk(SLACK_REVIEWER)
          : { ok: false, error: "users_not_found" },
      ),
    ),
  );
}

export function serveVerifiedEmails(
  reads: Array<{ databaseId: number; emails: string[] } | "unavailable">,
) {
  mswServer.use(
    http.get("https://api.github.com/app/installations/456", () =>
      HttpResponse.json({
        account: { login: "getsentry", type: "Organization" },
      }),
    ),
    http.post(
      "https://api.github.com/app/installations/456/access_tokens",
      () =>
        HttpResponse.json(
          {
            token: "ghs_test",
            expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          },
          { status: 201 },
        ),
    ),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      const { operationName } = (await request.json()) as {
        operationName: string;
      };
      if (operationName !== "VerifiedDomainEmails") {
        return HttpResponse.json({ data: null });
      }
      const read = reads.length > 1 ? reads.shift()! : reads[0]!;
      if (read === "unavailable") {
        return HttpResponse.json({ message: "Unavailable" }, { status: 503 });
      }
      return HttpResponse.json({
        data: {
          user: {
            databaseId: read.databaseId,
            login: REVIEWER.login,
            organizationVerifiedDomainEmails: read.emails,
          },
        },
      });
    }),
  );
}
