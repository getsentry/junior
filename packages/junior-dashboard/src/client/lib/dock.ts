export function dockFalloff(distance: number, radius: number): number {
  return distance < radius
    ? (1 + Math.cos((Math.PI * distance) / radius)) / 2
    : 0;
}
