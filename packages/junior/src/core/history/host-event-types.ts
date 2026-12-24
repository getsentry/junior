export const JUNIOR_NATIVE_EVENT_NAMESPACE = "junior" as const;

export const STEP_FACT_EVENT_TYPE = "turn_step_fact";

export const INPUT_READ_EVENT_TYPE = "turn_input_read";

export const CORE_HOST_EVENT_TYPES: ReadonlySet<string> = new Set([
  STEP_FACT_EVENT_TYPE,
  INPUT_READ_EVENT_TYPE,
]);
