import { expect, type Locator } from "@playwright/test";

export async function expectFrameToFitPage(frame: Locator): Promise<void> {
  const height = await frame
    .contentFrame()
    .locator("html")
    .evaluate((html) => Math.ceil(html.getBoundingClientRect().height));
  await expect(frame).toHaveCSS("height", `${height}px`);
}

export async function centerFittedFrame(frame: Locator): Promise<void> {
  await expectFrameToFitPage(frame);
  await frame.evaluate((element) => {
    element.scrollIntoView({ block: "center" });
    return new Promise((resolve) => requestAnimationFrame(resolve));
  });
}
