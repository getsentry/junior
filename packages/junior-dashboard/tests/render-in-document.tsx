import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

export async function renderInDocument(node: ReactNode): Promise<HTMLElement> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });
  return container;
}

export async function waitForElement(selector: string): Promise<Element> {
  return vi.waitFor(() => {
    const element = document.querySelector(selector);
    if (!element) {
      throw new Error(`No element matches ${selector}`);
    }
    return element;
  });
}
