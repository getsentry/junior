import { describe, expect, it } from "vitest";
import { signedInJuniorApi } from "../../../fixtures/viewer-api";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

describe("conversation pending messages API", () => {
  it.each(["GET", "DELETE"])(
    "returns 404 to %s for unknown conversations",
    async (method) => {
      const app = await signedInJuniorApi(testApp(), "reader@example.com");
      const response = await app.request(
        "http://localhost/api/threads/missing/queued-messages",
        { method },
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Thread not found." });
    },
  );
});
