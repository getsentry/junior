export function objectSource(plugin: string): string | undefined {
  return plugin === "junior" ? undefined : plugin;
}
