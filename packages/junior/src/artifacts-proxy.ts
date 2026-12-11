import { next } from "@vercel/functions";
import { checkArtifactFileRequest } from "@/artifacts/edge";
import { readArtifactsEnv } from "@/config/artifacts";
import { readSecretsEnv } from "@/config/secrets";

/**
 * The Routing Middleware of a Junior app on Vercel that hosts artifacts, as
 * the default export of its `proxy.ts`, with the matcher `/_a/:path*`.
 */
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
