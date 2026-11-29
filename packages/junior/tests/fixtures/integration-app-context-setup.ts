import { beforeEach } from "vitest";
import { installTestAppContext } from "./app-context";
import { useDatabase } from "./sql";

// Setup file of the suites that run the real wiring: the integration
// project and the eval suites. That wiring reads the installed app context
// and the database. Each test gets its own context and empty tables: the
// context's state caches rows, such as Identities.
useDatabase();

beforeEach(() => {
  installTestAppContext();
});
