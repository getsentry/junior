import { onTestFinished } from "vitest";
import { createApp, type JuniorApp, type JuniorAppOptions } from "@/app";

/**
 * Build an app with `createApp` for the current test. The app closes when
 * the test ends, before the test apps that it was built after.
 */
export async function createTestApp(
  options?: JuniorAppOptions,
): Promise<JuniorApp> {
  const app = await createApp(options);
  onTestFinished(() => app.context.close());
  return app;
}
