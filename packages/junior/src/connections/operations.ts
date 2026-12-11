/**
 * List the operations on the viewer's plugin accounts. Connections belong to
 * the viewer's User id, which is the web Actor id and the credential subject
 * for the viewer's Conversations.
 */
import type { SignedInOperation } from "@/api/operation";
import { disconnectConnectionOperation } from "./operations/disconnect-connection";
import { listConnectionsOperation } from "./operations/list-connections";
import { startConnectionOperation } from "./operations/start-connection";

/** Every connection operation. */
export const connectionOperations: readonly SignedInOperation[] = [
  listConnectionsOperation,
  startConnectionOperation,
  disconnectConnectionOperation,
];
