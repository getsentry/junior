const INTERRUPTED_MARKER = "\n\n[Response interrupted before completion]";

export function getInterruptionMarker(): string {
  return INTERRUPTED_MARKER;
}
