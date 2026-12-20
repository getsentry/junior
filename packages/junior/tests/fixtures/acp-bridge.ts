import * as acp from "@agentclientprotocol/sdk";
import type { AcpBridge } from "@/cli/acp-bridge/bridge";

type AttachedClient = {
  attached: Promise<void>;
  end: () => void;
  input: WritableStream<Uint8Array>;
  output: ReadableStream<Uint8Array>;
};

export function attachClient(bridge: AcpBridge): AttachedClient {
  let inputController!: ReadableStreamDefaultController<Uint8Array>;
  const bridgeInput = new ReadableStream<Uint8Array>({
    start: (controller) => {
      inputController = controller;
    },
  });
  const fromBridge = new TransformStream<Uint8Array, Uint8Array>();
  return {
    attached: bridge.attach(acp.ndJsonStream(fromBridge.writable, bridgeInput)),
    end: () => {
      try {
        inputController.close();
      } catch {}
    },
    input: new WritableStream<Uint8Array>({
      write: (chunk) => inputController.enqueue(chunk),
    }),
    output: fromBridge.readable,
  };
}
