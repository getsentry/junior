export function automationCardStatus(automation: {
  status: string;
  statusReason?: string | null | undefined;
  triggerProblems?: readonly string[] | undefined;
}): { status: string; warning: string | undefined } {
  const problems = automation.triggerProblems ?? [];
  const warning = [
    automation.status === "blocked"
      ? (automation.statusReason ?? "This automation is blocked.")
      : undefined,
    problems.length > 0
      ? ["Trigger unavailable.", ...problems].join(" ")
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  return {
    status:
      automation.status === "active" && problems.length > 0
        ? "unavailable"
        : automation.status,
    warning: warning || undefined,
  };
}
