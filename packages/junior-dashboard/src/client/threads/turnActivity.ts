type TurnReport = { turnActive: boolean };

export function threadTurnIsActive(
  detail: TurnReport | null | undefined,
  conversation?: TurnReport | null,
): boolean {
  return (detail ?? conversation)?.turnActive ?? false;
}
