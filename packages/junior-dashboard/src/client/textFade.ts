export const fadeTextClass =
  "min-w-0 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_left,transparent,black_2rem)]";

export const fadeOverflowClass =
  "min-w-0 overflow-hidden whitespace-nowrap data-[overflow]:[mask-image:linear-gradient(to_left,transparent,black_2rem)]";

export function fadeWhenOverflowing(element: HTMLElement | null) {
  if (!element) return;
  const measure = () =>
    element.toggleAttribute(
      "data-overflow",
      element.scrollWidth > element.clientWidth,
    );
  measure();
  const resize = new ResizeObserver(measure);
  resize.observe(element);
  const text = new MutationObserver(measure);
  text.observe(element, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  return () => {
    resize.disconnect();
    text.disconnect();
  };
}
