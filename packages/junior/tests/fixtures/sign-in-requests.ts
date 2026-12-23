import { expect } from "vitest";
import type * as z from "zod";
import type { AppContext } from "@/app/context";
import { signInRequestListSchema } from "@/api/schema";
import type { signInRequestKeySchema } from "@/connections/schema/sign-in-request";
import { signedInJuniorApi } from "./viewer-api";

type SignInRequestKey = z.infer<typeof signInRequestKeySchema>;

type ApiRequest = (path: string, init: RequestInit) => Promise<Response>;

export function signInRequestsApi(request: ApiRequest) {
  return {
    async list() {
      const response = await request("/api/sign-in-requests", {});
      expect(response.status).toBe(200);
      return signInRequestListSchema.parse(await response.json())
        .signInRequests;
    },
    async connect(key: SignInRequestKey, contentType = "application/json") {
      return await request("/api/sign-in-requests/connect", {
        body: JSON.stringify(key),
        headers: { "content-type": contentType },
        method: "POST",
      });
    },
  };
}

export async function settingsSignIns(app: AppContext, email: string) {
  const api = await signedInJuniorApi(app, email);
  return signInRequestsApi(
    async (path, init) => await api.request(`http://localhost${path}`, init),
  );
}
