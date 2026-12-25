import { respond } from "./respond.mjs";

export function archives(request) {
  if (!request.params.id) {
    return respond(400, { error: "missing id" });
  }
  return respond(200, { archive: request.params.id });
}
