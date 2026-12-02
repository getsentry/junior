import type { EventTriggerDescription } from "@sentry/junior-plugin-api";

/** List an Event trigger's filters and exclude filters. */
export function TriggerFilters(props: {
  trigger: Pick<EventTriggerDescription, "exclude" | "filters">;
}) {
  const { exclude, filters } = props.trigger;
  return (
    <div className="mt-1 text-xs text-dashboard-text-muted">
      {filters.length === 0 ? (
        <p className="m-0">
          {exclude.length === 0
            ? "No filters. Runs on every selected event."
            : "Runs on every selected event unless one below matches."}
        </p>
      ) : (
        <>
          <p className="m-0">Every filter must match:</p>
          <FilterList filters={filters} />
        </>
      )}
      {exclude.length > 0 ? (
        <>
          <p className="m-0">Skip when any of these match:</p>
          <FilterList filters={exclude} />
        </>
      ) : null}
    </div>
  );
}

function FilterList(props: { filters: readonly string[] }) {
  return (
    <ul className="m-0 list-disc pl-5">
      {props.filters.map((filter) => (
        <li className="break-words" key={filter}>
          {filter}
        </li>
      ))}
    </ul>
  );
}
