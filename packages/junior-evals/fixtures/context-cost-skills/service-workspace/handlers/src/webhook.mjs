import { respond } from "./respond.mjs";

export function webhook(request) {
  if (!request.params.id) {
    return respond(400, { error: "missing id" });
  }
  return respond(200, { webhook: request.params.id });
}
