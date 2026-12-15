import type { JuniorSqlExecutor } from "@/db/db";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";

export function createPooledJuniorSqlExecutor(args: {
  applicationName: string;
  connectionString: string;
}): {
  db: JuniorSqlExecutor;
  close(): Promise<void>;
} {
  const executor = createPostgresJuniorSqlExecutor({
    applicationName: args.applicationName,
    connectionString: args.connectionString,
  });
  return {
    db: executor,
    close: async () => {
      await executor.close();
    },
  };
}
