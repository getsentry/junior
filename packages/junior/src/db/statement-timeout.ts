interface SessionClient {
  query(statement: string): Promise<unknown>;
}

export function turnOffStatementTimeout(pool: {
  emit(event: "error", error: unknown, client: SessionClient): boolean;
  on(event: "connect", listener: (client: SessionClient) => void): unknown;
}): void {
  pool.on("connect", (client) => {
    client.query("SET statement_timeout = 0").catch((error: unknown) => {
      pool.emit("error", error, client);
    });
  });
}
