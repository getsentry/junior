import { reply } from "./respond.mjs";

export function members(request) {
  if (!request.params.id) {
    return reply({ status: 400, body: { error: "missing id" } });
  }
  return reply({ status: 200, body: { member: request.params.id } });
}
