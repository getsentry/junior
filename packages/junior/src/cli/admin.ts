/**
 * Operator CLI for the Junior-wide admin role.
 *
 * Admin changes happen only here, out of band. The dashboard and Slack can
 * read the role but cannot change it, so no one can make themselves admin.
 */
import type { AppContext } from "@/app/context-types";
import type { Env } from "@/config/fields";
import { withCliAppContext } from "./context";
import {
  listAdminUsersFromSql,
  setUserAdminFromSql,
} from "@/chat/plugins/viewer";
import type { JuniorDatabase } from "@/db/db";
import { CLI_USAGE } from "./run";

type AdminCommand =
  | { kind: "list" }
  | { kind: "grant" | "revoke"; email: string };

/**
 * Run `junior admin list`, `grant <email>`, or `revoke <email>`. `env` is
 * the CLI process env.
 */
export async function runAdmin(argv: string[], env: Env): Promise<number> {
  const command = parseAdminCommand(argv);
  if (!command) {
    console.error(CLI_USAGE);
    return 1;
  }
  return await withCliAppContext({ env }, async (context) =>
    runAdminCommand(context, context.sql.db(), command),
  );
}

function parseAdminCommand(argv: string[]): AdminCommand | undefined {
  const [subcommand, email, ...rest] = argv;
  if (subcommand === "list" && email === undefined) return { kind: "list" };
  if (
    (subcommand === "grant" || subcommand === "revoke") &&
    email?.trim() &&
    rest.length === 0
  ) {
    return { kind: subcommand, email };
  }
  return undefined;
}

async function runAdminCommand(
  app: Pick<AppContext, "state">,
  db: JuniorDatabase,
  command: AdminCommand,
): Promise<number> {
  if (command.kind === "list") {
    const admins = await listAdminUsersFromSql(db);
    if (admins.length === 0) console.log("No admins.");
    for (const admin of admins) console.log(admin.email);
    return 0;
  }

  const { email } = command;
  const isAdmin = command.kind === "grant";
  const user = await setUserAdminFromSql(app, db, email, isAdmin);
  if (!user) {
    console.error(
      isAdmin
        ? `Could not grant admin: "${email}" is not a valid email.`
        : `No User has the email "${email}".`,
    );
    return 1;
  }
  console.log(
    isAdmin
      ? `${user.email} is now an admin.`
      : `${user.email} is no longer an admin.`,
  );
  return 0;
}
