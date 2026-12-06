import { describe, expect, test } from "vitest";
import { createJuniorApi } from "@/api";
import { operations } from "@/api/operations";
import { createTestAppContext } from "../../fixtures/app-context";

type DocumentOperation = {
  operationId: string;
  parameters?: { name: string; in: string }[];
  requestBody?: {
    content: { "application/json": { schema: { properties: object } } };
  };
};
type Document = {
  paths: Record<string, Record<string, DocumentOperation>>;
};

describe("OpenAPI document", () => {
  test("describes each operation at the route that serves it", async () => {
    const api = createJuniorApi({ app: createTestAppContext() });
    const response = await api.request("http://localhost/api/openapi.json");
    expect(response.status).toBe(200);
    const document = (await response.json()) as Document;
    const again = await api.request("http://localhost/api/openapi.json");
    expect(await again.json()).toEqual(document);

    for (const operation of operations) {
      const { api: route } = operation;
      expect({ name: operation.name, route }).toEqual({
        name: operation.name,
        route: expect.anything(),
      });
      if (!route) continue;
      const path = route.path.replace(/:(\w+)/g, "{$1}");
      // A signed-out request reaches the operation's route, not a 404.
      const served = await api.request(
        `http://localhost${route.path.replace(/:\w+/g, "x")}`,
        { method: route.method },
      );
      expect({
        name: operation.name,
        documented:
          document.paths[path]?.[route.method.toLowerCase()]?.operationId,
        status: served.status,
      }).toEqual({
        name: operation.name,
        documented: operation.name,
        status: 401,
      });
    }

    expect(
      document.paths["/api/automations/{id}/versions"]!["get"]!.parameters,
    ).toEqual([expect.objectContaining({ name: "id", in: "path" })]);
    expect(
      document.paths["/api/inbox-items"]!["get"]!.parameters,
    ).toContainEqual(expect.objectContaining({ name: "limit", in: "query" }));
    expect(
      Object.keys(
        document.paths["/api/conversations/{conversationId}/title"]!["patch"]!
          .requestBody!.content["application/json"].schema.properties,
      ),
    ).toEqual(["title"]);
  });
});
