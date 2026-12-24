import { respond } from "./respond.mjs";

export function tokens(request) {
  if (!request.params.id) {
    return respond(400, { error: "missing id" });
  }
  return respond(200, { token: request.params.id });
}
