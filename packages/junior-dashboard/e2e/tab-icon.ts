import { expect, type Page } from "@playwright/test";

export async function tabIconAccentSpots(page: Page): Promise<string[]> {
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute("href", /^data:image\/png;base64,/);
  const href = (await icon.getAttribute("href"))!;
  return page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.fillStyle = getComputedStyle(document.documentElement)
      .getPropertyValue("--color-dashboard-accent")
      .trim();
    context.fillRect(0, 0, 1, 1);
    const accent = [...context.getImageData(0, 0, 1, 1).data];
    context.drawImage(image, 0, 0);
    const size = image.width;
    const inset = Math.round(size * 0.16);
    const spots = {
      badgeRight: [Math.round(size * 0.42), Math.round(size * 0.24)],
      bottomRight: [size - inset, size - inset],
      eye: [Math.round(size * 0.6), Math.round(size * 0.4)],
      topLeft: [Math.round(size * 0.05), Math.round(size * 0.19)],
      topRight: [size - inset, inset],
    };
    return Object.entries(spots)
      .filter(([, [x, y]]) => {
        const pixel = [...context.getImageData(x!, y!, 1, 1).data];
        return pixel.every((value, i) => Math.abs(value - accent[i]!) < 8);
      })
      .map(([name]) => name);
  }, href);
}
