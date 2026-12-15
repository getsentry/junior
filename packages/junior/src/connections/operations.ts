import type { SignedInOperation } from "@/api/operation";
import { disconnectConnectionOperation } from "./operations/disconnect-connection";
import { listConnectionsOperation } from "./operations/list-connections";
import { startConnectionOperation } from "./operations/start-connection";

export const connectionOperations: readonly SignedInOperation[] = [
  listConnectionsOperation,
  startConnectionOperation,
  disconnectConnectionOperation,
];
