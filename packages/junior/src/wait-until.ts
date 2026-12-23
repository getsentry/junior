export type WaitUntilFn = (
  task: Promise<unknown> | (() => Promise<unknown>),
) => void;
