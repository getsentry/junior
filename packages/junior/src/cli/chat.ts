import {
  stdin as defaultStdin,
  stderr as defaultStderr,
  stdout as defaultStdout,
} from "node:process";
import { randomUUID } from "node:crypto";
import * as readline from "node:readline/promises";
import { createJiti } from "jiti";
import { loadAppPluginSet } from "@/plugin-module";
import type { ConfigInput } from "@/config";
import { normalizeLocalThreadId } from "@/chat/local/thread";
import { pluginCatalogConfigFromEnv, type JuniorPluginSet } from "@/plugins";
import {
  validatePluginEgressCredentialHooks,
  validatePluginRegistrations,
} from "@/chat/plugins/validation";
import type { AppContext } from "@/app/context-types";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";
import type { CoreChatSession, CoreToolResult } from "./chat-core-engine";
import { withCliAppContext } from "./context";
import { freeLocalPort } from "./local-port";

export const CHAT_USAGE = "usage: junior chat\n       junior chat -p <message>";

export type ChatCommandOptions =
  | { mode: "interactive" }
  | { message: string; mode: "prompt" };

export interface ChatIo {
  error: (line: string) => Promise<void> | void;
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  write: (text: string) => Promise<void> | void;
}

const DEFAULT_IO: ChatIo = {
  error: (line) => writeStream(defaultStderr, `${line}\n`),
  input: defaultStdin,
  output: defaultStdout,
  write: (text) => writeStream(defaultStdout, text),
};
const localPluginLoader = createJiti(import.meta.url, { moduleCache: false });

class ChatOutputError extends Error {
  constructor(error: unknown) {
    super(errorMessage(error));
    this.name = "ChatOutputError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function deliverReply(io: ChatIo, text: string): Promise<void> {
  try {
    await io.write(formatReply(text));
  } catch (error) {
    throw new ChatOutputError(error);
  }
}

async function reportStatus(io: ChatIo, status: string): Promise<void> {
  try {
    await io.error(status);
  } catch (error) {
    throw new ChatOutputError(error);
  }
}

async function reportSignInLink(
  io: ChatIo,
  request: OAuthAuthorizationRequest,
): Promise<void> {
  await reportStatus(
    io,
    `${request.label}:\n${request.authorizationUrl}\n${request.completionText}`,
  );
}

function formatToolPayload(payload: unknown): string {
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    Object.keys(payload).length === 0
  ) {
    return "";
  }
  const rendered = JSON.stringify(payload);
  if (rendered.length <= 500) {
    return ` ${rendered}`;
  }
  return ` ${rendered.slice(0, 497)}...`;
}

async function reportToolResult(
  io: ChatIo,
  result: CoreToolResult,
): Promise<void> {
  if (result.isError) {
    await reportStatus(
      io,
      `tool: ${result.toolName} error ${result.text || "Tool execution failed"}`,
    );
    return;
  }
  await reportStatus(
    io,
    `tool: ${result.toolName} ok${formatToolPayload(result.details ?? {})}`,
  );
}

function writeStream(
  stream: NodeJS.WritableStream,
  text: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(text, (error?: Error | null) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

async function loadLocalPluginSet(): Promise<JuniorPluginSet | undefined> {
  return await loadAppPluginSet(process.cwd(), async (moduleRef) =>
    localPluginLoader.import<Record<string, unknown>>(moduleRef.importPath),
  );
}

async function withLocalChatContext<T>(
  pluginSet: JuniorPluginSet | null | undefined,
  options: ConfigInput,
  run: (context: AppContext) => Promise<T>,
): Promise<T> {
  const resolvedPluginSet =
    pluginSet === undefined
      ? await loadLocalPluginSet()
      : (pluginSet ?? undefined);
  const config: ConfigInput = {
    ...options,
    state: {
      adapter: process.env["JUNIOR_STATE_ADAPTER"] ? undefined : "memory",
    },
  };
  return await withCliAppContext(
    { config, env: process.env, pluginSet: resolvedPluginSet },
    async (context) => {
      if (resolvedPluginSet || pluginCatalogConfigFromEnv()) {
        const registrations = resolvedPluginSet?.registrations ?? [];
        context.catalog.getSignature();
        validatePluginRegistrations(context.catalog, registrations);
        validatePluginEgressCredentialHooks(context.catalog, registrations);
      }
      context.sql.db();
      return await run(context);
    },
  );
}

function parseChatArgs(argv: string[]): ChatCommandOptions | undefined {
  if (argv.length === 0) {
    return { mode: "interactive" };
  }

  if (argv[0] !== "-p") {
    return undefined;
  }

  const message = argv.slice(1).join(" ").trim();
  if (!message) {
    return undefined;
  }

  return { message, mode: "prompt" };
}

function formatReply(text: string): string {
  return `${text.trim() || "[empty response]"}\n`;
}

function newRunThreadId(): string {
  const threadId = normalizeLocalThreadId({
    alias: `run-${randomUUID()}`,
  });
  if (!threadId) {
    throw new Error("Invalid local conversation name");
  }
  return threadId;
}

function localDevServerUrl(): string {
  return `http://127.0.0.1:${process.env["PORT"]?.trim() || "3000"}`;
}

const LOCAL_RUN_CONFIG: ConfigInput = {
  eventEmbeddings: { enabled: true },
  turnEngine: "core",
};

async function withChatSession<T>(
  io: ChatIo,
  pluginSet: JuniorPluginSet | null | undefined,
  run: (session: CoreChatSession) => Promise<T>,
): Promise<T> {
  const queueUrl = `http://127.0.0.1:${await freeLocalPort()}`;
  return await withLocalChatContext(
    pluginSet,
    { ...LOCAL_RUN_CONFIG, queue: { apiUrl: queueUrl } },
    async (context) => {
      const { startCoreChatSession } = await import("./chat-core-engine");
      const { createLocalSandboxEgressSignalTransport } =
        await import("@/chat/local/sandbox-egress-signals");
      const session = await startCoreChatSession(context, {
        sandboxEgressSignals:
          createLocalSandboxEgressSignalTransport(localDevServerUrl()),
        deliverSignInLink: (request) => reportSignInLink(io, request),
      });
      try {
        return await run(session);
      } finally {
        await session.close();
      }
    },
  );
}

async function sendMessage(
  io: ChatIo,
  session: CoreChatSession,
  threadId: string,
  message: string,
): Promise<boolean> {
  const result = await session.send({ threadId, message });
  for (const toolResult of result.toolResults) {
    // oxlint-disable-next-line no-await-in-loop -- Tool results print in order.
    await reportToolResult(io, toolResult);
  }
  if (result.outcome === "completed") {
    await deliverReply(io, result.reply);
    return true;
  }
  if (result.reply) {
    await deliverReply(io, result.reply);
  } else {
    await reportStatus(io, `Turn ${result.outcome}: ${result.reason}`);
  }
  return false;
}

async function runPrompt(
  options: Extract<ChatCommandOptions, { mode: "prompt" }>,
  io: ChatIo,
  pluginSet: JuniorPluginSet | null | undefined,
): Promise<number> {
  return await withChatSession(io, pluginSet, async (session) =>
    (await sendMessage(io, session, newRunThreadId(), options.message)) ? 0 : 1,
  );
}

async function runInteractive(
  io: ChatIo,
  pluginSet: JuniorPluginSet | null | undefined,
): Promise<void> {
  await withChatSession(io, pluginSet, async (session) => {
    const threadId = newRunThreadId();
    const rl = readline.createInterface({
      input: io.input,
      output: io.output,
      terminal: true,
    });
    try {
      /* oxlint-disable no-await-in-loop -- The REPL reads and runs one message at a time. */
      while (true) {
        const message = (await rl.question("junior> ")).trim();
        if (!message) {
          continue;
        }
        if (message === "/exit" || message === "/quit") {
          break;
        }
        try {
          await sendMessage(io, session, threadId, message);
        } catch (error) {
          if (error instanceof ChatOutputError) {
            throw error;
          }
          await reportStatus(io, errorMessage(error));
        }
      }
      /* oxlint-enable no-await-in-loop */
    } finally {
      rl.close();
    }
  });
}

export async function runChat(
  argv: string[],
  io: ChatIo = DEFAULT_IO,
  deps: { pluginSet?: JuniorPluginSet | null | undefined } = {},
): Promise<number> {
  const options = parseChatArgs(argv);
  if (!options) {
    await io.error(CHAT_USAGE);
    return 1;
  }

  try {
    if (options.mode === "prompt") {
      return await runPrompt(options, io, deps.pluginSet);
    }
    await runInteractive(io, deps.pluginSet);
    return 0;
  } catch (error) {
    await io.error(errorMessage(error));
    return 1;
  }
}
