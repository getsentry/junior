export function eventLabel(eventType: string, resourceType: string): string {
  const parts = eventType.split(".");
  const rest =
    parts[0] === resourceType && parts.length > 1 ? parts.slice(1) : parts;
  return rest.join(" ").replaceAll("_", " ");
}
