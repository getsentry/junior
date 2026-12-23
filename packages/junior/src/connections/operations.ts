import type { SignedInOperation } from "@/operations/operation";
import { connectSignInRequestOperation } from "./operations/connect-sign-in-request";
import { disconnectConnectionOperation } from "./operations/disconnect-connection";
import { listConnectionsOperation } from "./operations/list-connections";
import { listSignInRequestsOperation } from "./operations/list-sign-in-requests";
import { startConnectionOperation } from "./operations/start-connection";

export const connectionOperations: readonly SignedInOperation[] = [
  listConnectionsOperation,
  startConnectionOperation,
  disconnectConnectionOperation,
  listSignInRequestsOperation,
  connectSignInRequestOperation,
];
