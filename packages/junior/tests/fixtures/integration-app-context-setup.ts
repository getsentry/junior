import { beforeEach } from "vitest";
import { installTestAppContext } from "./app-context";

// Setup file of the suites that run the real wiring: the integration
// project and the eval suites. That wiring reads the installed app context.
// Each test gets its own: the database empties before each test, and the
// context's state caches its rows, such as Identities.
beforeEach(() => {
  installTestAppContext();
});
