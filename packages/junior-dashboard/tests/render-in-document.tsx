import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, vi } from "vitest";

/**
 * Mount a React tree in the test document, like the dashboard does in a
 * browser, and unmount it when the test ends. Needs a DOM test environment.
 */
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

/** Wait until the document holds an element that matches the selector. */
export async function waitForElement(selector: string): Promise<Element> {
  return vi.waitFor(() => {
    const element = document.querySelector(selector);
    if (!element) {
      throw new Error(`No element matches ${selector}`);
    }
    return element;
  });
}
