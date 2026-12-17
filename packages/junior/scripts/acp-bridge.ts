import { runAcp } from "../src/cli/acp";

const exitCode = await runAcp(process.argv.slice(2), process.env);
process.exit(exitCode);
