import { http, HttpResponse } from "msw";
import { mswServer } from "../msw/server";
import { routeEmbeddings } from "./ai-gateway";

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v4/ai";

export type RerankRequest = {
  documents: string[];
  query: string;
  question: string;
};

type RetrievalModelOptions = {
  rerank: (query: string, document: string) => number | undefined;
};

export function mockEmbeddings(
  vectorFor: (text: string) => readonly number[],
  options: { tokensPerText?: number } = {},
): string[][] {
  const calls: string[][] = [];
  mswServer.use(
    http.post(`${GATEWAY_URL}/embedding-model`, async ({ request }) => {
      const body = (await request.json()) as { values: string[] };
      calls.push(body.values);
      return HttpResponse.json({
        embeddings: body.values.map(vectorFor),
        usage: {
          tokens: body.values.length * (options.tokensPerText ?? 1),
        },
      });
    }),
  );
  return calls;
}

export function rejectNextEmbedding(): void {
  mswServer.use(
    http.post(
      `${GATEWAY_URL}/embedding-model`,
      () =>
        HttpResponse.json(
          { error: { message: "invalid request", type: "invalid_request" } },
          { status: 400 },
        ),
      { once: true },
    ),
  );
}

export async function mockRetrievalModels(
  options: RetrievalModelOptions,
): Promise<RerankRequest[]> {
  const rerankRequests: RerankRequest[] = [];
  await routeEmbeddings();
  mswServer.use(
    http.post(`${GATEWAY_URL}/decision-model`, async ({ request }) => {
      const { questions, stateParts } = (await request.clone().json()) as {
        questions: Record<
          string,
          { instructions: { candidate?: string; question: string } }
        >;
        stateParts: { text: string }[];
      };
      const documents = Object.values(questions).flatMap(
        ({ instructions }) => instructions.candidate ?? [],
      );
      if (documents.length === 0) return;
      const query = stateParts.map(({ text }) => text).join("");
      const { question } = Object.values(questions)[0]!.instructions;
      rerankRequests.push({ documents, query, question });
      const scores = documents.map((document) =>
        options.rerank(query, document),
      );
      if (scores.some((score) => score === undefined)) {
        return HttpResponse.json(
          { error: { message: "invalid request", type: "invalid_request" } },
          { status: 400 },
        );
      }
      return HttpResponse.json({
        answers: Object.fromEntries(
          Object.keys(questions).map((id, index) => [
            id,
            { type: "boolean", probability: scores[index] },
          ]),
        ),
        usage: {},
      });
    }),
  );
  return rerankRequests;
}
