import type { Locator, Page } from "@playwright/test";

type MenuWindow = typeof window & { menuCancelled?: boolean };

export async function rightClickCancelled(target: Locator): Promise<boolean> {
  const page = target.page();
  await page.evaluate(() => {
    const menuWindow = window as MenuWindow;
    delete menuWindow.menuCancelled;
    window.addEventListener(
      "contextmenu",
      (event) => {
        setTimeout(() => {
          menuWindow.menuCancelled = event.defaultPrevented;
        });
      },
      { capture: true, once: true },
    );
  });
  await target.click({ button: "right" });
  await page.waitForFunction(() => "menuCancelled" in window);
  return page.evaluate(() => Boolean((window as MenuWindow).menuCancelled));
}

export async function holdTouch(
  page: Page,
  target: Locator,
  position: { x: number; y: number },
): Promise<(end?: "touchEnd" | "touchCancel") => Promise<void>> {
  await page.evaluate(() => {
    delete document.documentElement.dataset["touchPoint"];
    window.addEventListener(
      "mousemove",
      (event) => {
        document.documentElement.dataset["touchPoint"] =
          `${event.clientX},${event.clientY}`;
      },
      { once: true },
    );
  });
  await target.hover({ position });
  const point = await page.waitForFunction(() => {
    const value = document.documentElement.dataset["touchPoint"];
    if (!value) return false;
    const [x = 0, y = 0] = value.split(",").map(Number);
    return { x, y };
  });
  const touchPoint = await point.jsonValue();
  if (!touchPoint) throw new Error("The mouse did not reach the target.");
  const { x, y } = touchPoint;
  await page.mouse.move(0, 0);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", {
    touchPoints: [{ id: 1, x, y }],
    type: "touchStart",
  });
  return async (end = "touchEnd") => {
    await touch.send("Input.dispatchTouchEvent", {
      touchPoints: [],
      type: end,
    });
    await touch.detach();
  };
}
