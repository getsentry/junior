export type AcpErrorContext = {
  connectionId?: string;
  threadId?: string;
  userId?: string;
};

export type ReportAcpError = (
  error: unknown,
  event:
    | "acp.transport.exception"
    | "acp.sse.exception"
    | "acp.sse.lock_cleanup.exception",
  context: AcpErrorContext,
) => void;
