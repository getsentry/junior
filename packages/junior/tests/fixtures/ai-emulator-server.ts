import type { Emulator } from "emulate";

let server: Promise<Emulator> | undefined;

export function startAiEmulator(): Promise<Emulator> {
  server ??= import("emulate").then(({ createEmulator }) =>
    createEmulator({ service: "ai", port: 0 }),
  );
  return server;
}

export async function resetAiEmulator(): Promise<void> {
  if (!server) return;
  const response = await fetch(new URL("/_ai/reset", (await server).url), {
    method: "POST",
  });
  if (!response.ok) {
    throw new Error(
      `AI emulator reset failed with ${response.status}: ${await response.text()}`,
    );
  }
}
