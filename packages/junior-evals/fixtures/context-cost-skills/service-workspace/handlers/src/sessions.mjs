import { reply } from "./respond.mjs";

export function sessions(request) {
  if (!request.params.id) {
    return reply({ status: 400, body: { error: "missing id" } });
  }
  return reply({ status: 200, body: { session: request.params.id } });
}
