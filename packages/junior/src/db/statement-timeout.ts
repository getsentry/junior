interface SessionClient {
  query(statement: string): Promise<unknown>;
}

export function turnOffStatementTimeout(
  client: SessionClient,
  done: (error?: unknown) => void,
): void {
  client.query("SET statement_timeout = 0").then(() => done(), done);
}
