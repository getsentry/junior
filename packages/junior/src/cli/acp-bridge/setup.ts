import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import { ACP_DEVICE_CODE_META } from "../../api/acp/loopback";
import { initializeParamsSchema } from "../../api/acp/schema";
import { JUNIOR_VERSION } from "../../version";
import type { AcpSignIn } from "./sign-in";

const setupInitializeSchema = initializeParamsSchema
  .pick({ protocolVersion: true })
  .strip()
  .extend({
    clientCapabilities: z
      .object({
        auth: z.object({ terminal: z.boolean().optional() }).optional(),
        _meta: z.record(z.string(), z.unknown()).nullish(),
      })
      .optional(),
  });

export function setupEndpoint(input: string): string {
  const url = URL.parse(input.trim());
  if (
    !url ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Enter an HTTPS URL without credentials, query, or fragment.",
    );
  }
  if (url.pathname === "/") url.pathname = "/api/acp";
  return url.href;
}

export async function savedEndpoint(
  configDir: string,
): Promise<string | undefined> {
  const file = path.join(configDir, "acp-url");
  try {
    return setupEndpoint(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

export async function promptEndpoint(): Promise<string> {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    return setupEndpoint(
      await terminal.question("Deployment URL (https://host/api/acp): "),
    );
  } finally {
    terminal.close();
  }
}

export async function signInAndSave({
  deviceCode,
  stream,
  configDir,
  url,
  signIn,
}: {
  deviceCode?: boolean;
  stream: acp.Stream;
  configDir: string;
  url: string;
  signIn: AcpSignIn;
}): Promise<void> {
  await acp
    .client({ name: "junior-setup" })
    .onRequest(acp.methods.client.elicitation.create, async ({ params }) => {
      if (params.mode !== "url" || typeof params.url !== "string")
        return { action: "decline" };
      await signIn({ url: params.url, message: params.message });
      return { action: "accept" };
    })
    .connectWith(stream, async (context) => {
      const result = await context.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { url: {} } },
      });
      if (!result.authMethods?.some((method) => method.id === "junior")) {
        throw new Error("This endpoint does not offer browser sign-in.");
      }
      const params: acp.AuthenticateRequest = { methodId: "junior" };
      if (deviceCode) params._meta = { [ACP_DEVICE_CODE_META]: true };
      await context.request(acp.methods.agent.authenticate, params);
    });
  const file = path.join(configDir, "acp-url");
  const temp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temp, url, { mode: 0o600, flag: "wx" });
  await fs.rename(temp, file);
}

export function setupAgent(): acp.AgentApp {
  const terminalSetup: acp.AuthMethod = {
    type: "terminal",
    id: "junior",
    name: "Set up and sign in",
    description:
      "Enter your deployment URL and sign in. You can also run junior acp setup in a terminal.",
    args: ["acp", "setup"],
  };
  function requireSetup(): never {
    throw acp.RequestError.authRequired(
      undefined,
      "Run junior acp setup, then reconnect.",
    );
  }
  return acp
    .agent({ name: "junior" })
    .onRequest(
      acp.methods.agent.initialize,
      setupInitializeSchema,
      ({ params }): acp.InitializeResponse => {
        const caps = params.clientCapabilities;
        const terminalAuth =
          caps?.auth?.terminal ?? caps?._meta?.["terminal-auth"] === true;
        return {
          protocolVersion: acp.PROTOCOL_VERSION,
          agentInfo: { name: "junior", version: JUNIOR_VERSION },
          agentCapabilities: {},
          authMethods: terminalAuth ? [terminalSetup] : [],
        };
      },
    )
    .onRequest(acp.methods.agent.session.new, requireSetup)
    .onRequest(acp.methods.agent.session.load, requireSetup)
    .onRequest(acp.methods.agent.authenticate, requireSetup);
}
