import type { AppContext } from "@/app/context-types";
import { resolvePublicOrigin } from "@/api/public-origin";
import { authenticateApiAccessToken } from "./grants";
import { API_PATH } from "./metadata";

export async function authenticateApiBearerToken(
  app: Pick<AppContext, "config" | "state">,
  request: Request,
  token: string,
): Promise<string | undefined> {
  const origin = resolvePublicOrigin(request, app.config.deployment.baseUrl);
  if (!origin) return undefined;
  return await authenticateApiAccessToken({
    resource: new URL(API_PATH, origin).toString(),
    state: app.state,
    token,
  });
}
