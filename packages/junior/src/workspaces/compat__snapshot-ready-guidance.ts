// Compat: delete with main's mailbox. Main's engine does not switch on a
// snapshot ready Event, so its model makes the call. Core drops this
// guidance when it switches (`pending-switch.ts`).

/** Guidance of a pending switch's ready Event, for main's model. */
export const compat__SNAPSHOT_READY_GUIDANCE =
  "Call switchWorkspace again with the same Workspace name.";
