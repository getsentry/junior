import { expect } from "vitest";
import type { AppContext } from "@/app/context";
import { signInRequestListSchema } from "@/api/schema";
import { signedInJuniorApi } from "./viewer-api";

type ApiRequest = (path: string, init: RequestInit) => Promise<Response>;

export function signInRequestsApi(request: ApiRequest) {
  return {
    async list() {
      const response = await request("/api/sign-in-requests", {});
      expect(response.status).toBe(200);
      return signInRequestListSchema.parse(await response.json())
        .signInRequests;
    },
  };
}

export async function settingsSignIns(app: AppContext, email: string) {
  const api = await signedInJuniorApi(app, email);
  return signInRequestsApi(
    async (path, init) => await api.request(`http://localhost${path}`, init),
  );
}
