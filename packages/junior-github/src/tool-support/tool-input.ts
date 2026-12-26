import {
  EgressAuthRequired,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";

export function nonEmptyString(
  value: string | undefined,
  name: string,
): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} must not be empty. Set it and call the tool again.`,
    );
  }
  return value.trim();
}

export function runtimeId(value: string | undefined, name: string): string {
  if (!value?.trim()) {
    throw new PluginToolInputError(
      `${name} is missing in this Turn. No change to the call can fix this.`,
    );
  }
  return value.trim();
}

export function isEgressAuthRequired(error: unknown): boolean {
  return (
    error instanceof EgressAuthRequired ||
    (error instanceof Error && error.name === "EgressAuthRequired")
  );
}
