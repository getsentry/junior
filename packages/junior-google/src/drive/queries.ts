export function driveQueryString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export function namedQuery(requester: string): string {
  const email = driveQueryString(requester);
  return `(${email} in readers or ${email} in writers or ${email} in owners)`;
}
