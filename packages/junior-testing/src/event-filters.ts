interface FilterResourceType {
  type: string;
  supportedEvents: readonly string[];
  matchFields?: Record<string, FilterField>;
}

interface FilterField {
  enum?: readonly string[];
  events?: readonly string[];
  kind: string;
  list?: true;
}

interface FilterEvent {
  eventType: string;
  data?: Record<string, unknown>;
}

export function filterEventMismatches(args: {
  resourceTypes: readonly FilterResourceType[];
  events: readonly FilterEvent[];
}): string[] {
  const mismatches = new Set<string>();
  for (const resourceType of args.resourceTypes) {
    for (const eventType of resourceType.supportedEvents) {
      const published = args.events.filter(
        (event) => event.eventType === eventType,
      );
      if (published.length === 0) {
        mismatches.add(`no fixture publishes ${eventType}`);
        continue;
      }
      for (const [key, field] of Object.entries(
        resourceType.matchFields ?? {},
      )) {
        const name = `${resourceType.type} filter ${key}`;
        const listed = field.events?.includes(eventType) ?? true;
        const values = published
          .map((event) => event.data?.[key])
          .filter((value) => value !== undefined);
        if (listed && values.length === 0) {
          mismatches.add(`${name} lists ${eventType}, which never sets it`);
        }
        if (!listed && values.length > 0) {
          mismatches.add(`${name} omits ${eventType}, which sets it`);
        }
        for (const value of values) {
          if (fitsField(value, field)) continue;
          mismatches.add(
            `${name} on ${eventType} has ${JSON.stringify(value)}, which does not fit`,
          );
        }
      }
    }
  }
  return [...mismatches];
}

function fitsField(value: unknown, field: FilterField): boolean {
  if (Array.isArray(value) !== Boolean(field.list)) return false;
  const entries: unknown[] = Array.isArray(value) ? value : [value];
  return (
    entries.length > 0 &&
    entries.every(
      (entry) =>
        typeof entry === field.kind &&
        (!field.enum || field.enum.includes(entry as string)),
    )
  );
}

interface IdentifiedEvent extends FilterEvent {
  eventKey: string;
  identifier: string;
}

export function identifierMatchMismatches<Match extends object>(args: {
  resourceTypes: readonly FilterResourceType[];
  events: readonly IdentifiedEvent[];
  matches: (match: Match, data: Record<string, unknown> | undefined) => boolean;
  toMatch: (event: {
    eventType: string;
    identifier: string;
  }) => Match | undefined;
}): string[] {
  const mismatches = new Set<string>();
  const identifiersByKey = new Map<string, Set<string>>();
  for (const event of args.events) {
    const identifiers = identifiersByKey.get(event.eventKey) ?? new Set();
    identifiers.add(event.identifier);
    identifiersByKey.set(event.eventKey, identifiers);
  }
  for (const event of args.events) {
    const name = `${event.identifier} on ${event.eventType}`;
    const match = args.toMatch(event);
    if (!match) {
      mismatches.add(`${event.identifier} has no match`);
      continue;
    }
    for (const key of Object.keys(match)) {
      if (declaresFilter(args.resourceTypes, event.eventType, key)) continue;
      mismatches.add(`${name} uses ${key}, which is not a filter`);
    }
    if (!args.matches(match, event.data)) {
      mismatches.add(`${name} does not match its own event`);
    }
    const others = args.events.filter(
      (other) =>
        other.eventType === event.eventType &&
        !identifiersByKey.get(other.eventKey)?.has(event.identifier),
    );
    if (others.length === 0) {
      mismatches.add(`${name} has no event on a different identifier`);
    }
    for (const other of others) {
      if (!args.matches(match, other.data)) continue;
      mismatches.add(`${name} also matches ${other.eventKey}`);
    }
  }
  return [...mismatches];
}

function declaresFilter(
  resourceTypes: readonly FilterResourceType[],
  eventType: string,
  key: string,
): boolean {
  return resourceTypes.some((resourceType) => {
    const field = resourceType.matchFields?.[key];
    return (
      field !== undefined &&
      resourceType.supportedEvents.includes(eventType) &&
      (field.events?.includes(eventType) ?? true)
    );
  });
}
