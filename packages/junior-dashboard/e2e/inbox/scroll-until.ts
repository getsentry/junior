import { expect, type Locator } from "@playwright/test";
import { waitForRender } from "../harness";

export async function scrollListUntil(
  scrollToEnd: () => Promise<void>,
  rows: Locator,
  target: Locator,
): Promise<void> {
  while (!(await target.isVisible())) {
    const shown = await rows.count();
    await scrollToEnd();
    await expect
      .poll(
        async () => (await target.isVisible()) || (await rows.count()) > shown,
      )
      .toBe(true);
  }
}

export async function scrollToLastStatus(region: Locator): Promise<void> {
  await region.evaluate((element) =>
    [...element.querySelectorAll('[role="status"]')]
      .at(-1)
      ?.scrollIntoView({ block: "center" }),
  );
}

export async function scrollToTop(element: Locator): Promise<void> {
  await element.evaluate((node) => node.scrollIntoView({ block: "start" }));
}

export async function scrollTranscriptUntil(
  transcript: Locator,
  row: Locator,
  direction: "down" | "up",
): Promise<void> {
  while ((await row.count()) === 0) {
    const step = await transcript.evaluate((element, direction) => {
      const { scrollHeight, scrollTop } = element;
      if (direction === "down") element.scrollTop = scrollHeight;
      else element.scrollTop -= element.clientHeight;
      return { moved: element.scrollTop !== scrollTop, scrollHeight };
    }, direction);
    if (step.moved) {
      await waitForRender(transcript.page());
      continue;
    }
    await expect
      .poll(
        async () =>
          (await row.count()) > 0 ||
          (await transcript.evaluate((element) => element.scrollHeight)) !==
            step.scrollHeight,
      )
      .toBe(true);
  }
}
