import { useDatabase } from "./sql";

// Setup file of the suites that run the real wiring: the integration
// project and the eval suites. Each test starts with empty tables.
useDatabase();
