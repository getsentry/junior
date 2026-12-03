/**
 * Production leaves experimental features off. The suite opts in so coverage
 * exercises the real wiring path without an env flag.
 */
export const SUITE_EXPERIMENTAL = {
  "passive-routing": true,
} as const;
