import { next } from "@vercel/functions";
import { checkArtifactFileRequest } from "@/artifacts/edge";
import { readArtifactsEnv } from "@/config/artifacts";
import { readSecretsEnv } from "@/config/secrets";

export default async function juniorArtifactsProxy(
  request: Request,
): Promise<Response> {
  const { domain } = readArtifactsEnv(process.env);
  if (!domain) return new Response("Not Found", { status: 404 });
  const secret = readSecretsEnv(process.env).juniorSecret;
  if (!secret) {
    throw new Error("Cannot check artifact sessions without JUNIOR_SECRET");
  }
  return (
    (await checkArtifactFileRequest(request, { domain, secret })) ?? next()
  );
}
