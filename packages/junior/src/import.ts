// Preload for a runtime that loads packages from `node_modules`, such as
// `nitro dev`: `node --import @sentry/junior/import`. Sentry instruments
// pi-ai when Node loads it, and `initSentry()` runs after Junior's modules
// load pi-ai. A production build instruments those packages itself.
import "@sentry/nitro/import";
