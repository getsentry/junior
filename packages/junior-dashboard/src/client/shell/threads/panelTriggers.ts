export function eventDetailsTrigger(
  root: HTMLElement | null,
  seq: number | undefined,
): HTMLButtonElement | undefined {
  return (
    root?.querySelector<HTMLButtonElement>(
      `[data-event-seq="${seq}"] button`,
    ) ?? undefined
  );
}

export function turnContextTrigger(
  root: HTMLElement | null,
  id: string | undefined,
): HTMLButtonElement | undefined {
  return [
    ...(root?.querySelectorAll<HTMLButtonElement>(
      `[data-turn-context-id="${CSS.escape(id ?? "")}"]`,
    ) ?? []),
  ].find((button) => button.getClientRects().length > 0);
}
