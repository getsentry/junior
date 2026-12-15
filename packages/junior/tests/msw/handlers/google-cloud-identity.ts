import { http, HttpResponse } from "msw";

export interface CloudIdentityMockRequest {
  authorization: string | null;
  url: string;
}

const groups = new Map<string, { id: string; members: string[] }>();
const requests: CloudIdentityMockRequest[] = [];
const PAGE_SIZE = 2;

export function setCloudIdentityGroup(email: string, members: string[]): void {
  groups.set(email, { id: `group-${groups.size + 1}`, members });
}

export function cloudIdentityRequests(): CloudIdentityMockRequest[] {
  return requests.map((request) => ({ ...request }));
}

export function resetCloudIdentityMockState(): void {
  groups.clear();
  requests.length = 0;
}

function capture(request: Request): void {
  requests.push({
    authorization: request.headers.get("authorization"),
    url: request.url,
  });
}

export const cloudIdentityHandlers = [
  http.get(
    "https://cloudidentity.googleapis.com/v1/groups:lookup",
    ({ request }) => {
      capture(request);
      const email = new URL(request.url).searchParams.get("groupKey.id") ?? "";
      const group = groups.get(email);
      return group
        ? HttpResponse.json({ name: `groups/${group.id}` })
        : HttpResponse.json(
            { error: { code: 404, message: "Not found", status: "NOT_FOUND" } },
            { status: 404 },
          );
    },
  ),
  http.get(
    "https://cloudidentity.googleapis.com/v1/groups/:id/memberships\\:searchTransitiveMemberships",
    ({ params, request }) => {
      capture(request);
      const group = [...groups.values()].find(
        (value) => value.id === params["id"],
      );
      if (!group) return HttpResponse.json({}, { status: 404 });
      const start = Number(
        new URL(request.url).searchParams.get("pageToken") ?? 0,
      );
      const end = start + PAGE_SIZE;
      const body: Record<string, unknown> = {
        memberships: group.members.slice(start, end).map((id) => ({
          member: `users/${id}`,
          preferredMemberKey: [{ id }],
          relationType: "DIRECT",
        })),
      };
      if (end < group.members.length) body["nextPageToken"] = String(end);
      return HttpResponse.json(body);
    },
  ),
];
