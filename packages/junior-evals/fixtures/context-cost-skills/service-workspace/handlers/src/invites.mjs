import { reply } from "./respond.mjs";

export function invites(request) {
  if (!request.params.id) {
    return reply({ status: 400, body: { error: "missing id" } });
  }
  return reply({ status: 200, body: { invite: request.params.id } });
}
