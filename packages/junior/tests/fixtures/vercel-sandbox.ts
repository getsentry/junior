import type {
  SandboxProvider,
  SandboxProviderServices,
} from "@/chat/sandbox/provider";
import {
  createVercelSandboxProvider,
  type VercelSandboxSdk,
} from "@/chat/sandbox/vercel/provider";
import type { SandboxFileSystem } from "@/chat/sandbox/workspace";

type VmSession = Parameters<VercelSandboxSdk["fileSystem"]>[0];

/**
 * A Vercel sandbox provider factory for `createTestAppContext` on fake
 * `@vercel/sandbox` calls. A fake session can carry its file system as `fs`.
 */
export function fakeVercelSandboxProvider(
  sdk: Pick<VercelSandboxSdk, "create" | "get">,
): (services: SandboxProviderServices) => SandboxProvider {
  return (services) =>
    createVercelSandboxProvider(services, { ...sdk, fileSystem });
}

function fileSystem(session: VmSession): SandboxFileSystem {
  if (hasFileSystem(session)) return session.fs;
  const missing = async (): Promise<never> => {
    throw new Error("The fake sandbox session has no fs");
  };
  return {
    readFile: missing,
    writeFile: missing,
    readdir: missing,
    stat: missing,
  };
}

function hasFileSystem(
  session: VmSession,
): session is VmSession & { fs: SandboxFileSystem } {
  return "fs" in session;
}
