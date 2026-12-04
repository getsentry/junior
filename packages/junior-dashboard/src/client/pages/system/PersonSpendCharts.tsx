import type { PersonSpendDay } from "@sentry/junior/api/schema";
import { useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, YAxis } from "recharts";

import { ChartHeader } from "../../components/charts/ChartHeader";
import { ChartLegend } from "../../components/charts/ChartLegend";
import {
  activityChartMargin,
  ActivityChartTooltipContent,
  ActivityChartXAxis,
  ActivityChartYAxis,
} from "../../components/charts/ActivityChart";
import type { TimeRangeDays } from "../../components/controls/TimeRangeSelector";
import { Card } from "../../components/layout/Card";
import { ChartContainer, ChartTooltip } from "../../components/ui/chart";
import { ToggleGroup, ToggleGroupItem } from "../../components/ui/toggle-group";
import { formatCompactNumber, formatCostSummary } from "../../format";

// One person runs few Turns in an hour, so a per-person ratio below a day is
// mostly noise. The 24h range shows the last week of days instead.
const MIN_DAYS = 7;

const PER_PERSON = {
  mean: { color: "var(--color-amber-400)", label: "Mean per person" },
  people: { color: "var(--color-cyan-400)", label: "Active people" },
} as const;

// Stacked bottom to top. Each key names its `*CostUsd` field and its
// `*Share` point, and every key after `person` is overhead.
const ACTOR_KEYS = ["person", "automation", "event", "other"] as const;

type ActorKey = (typeof ACTOR_KEYS)[number];

const BY_ACTOR = {
  person: { color: "var(--color-amber-400)", label: "People" },
  automation: { color: "var(--color-violet-400)", label: "Automations" },
  event: { color: "var(--color-cyan-400)", label: "Events" },
  other: { color: "var(--color-slate-400)", label: "Other" },
} satisfies Record<ActorKey, { color: string; label: string }>;

type Point = PersonSpendDay & {
  mean: number | null;
} & Record<`${ActorKey}Share`, number | null>;

function actorCost(day: PersonSpendDay, key: ActorKey): number {
  return day[`${key}CostUsd`];
}

function dayTotal(day: PersonSpendDay): number {
  return ACTOR_KEYS.reduce((total, key) => total + actorCost(day, key), 0);
}

// Share of a day's spend, or null on a day with no spend so the percent
// chart shows a gap instead of a drop to zero.
function share(value: number, total: number): number | null {
  return total ? (value / total) * 100 : null;
}

function formatShare(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

function formatCost(value: number | null | undefined): string {
  return value === null || value === undefined
    ? "—"
    : formatCostSummary({ total: value }) || "$0.00";
}

function formatAxisCost(value: number): string {
  return value < 100
    ? formatCostSummary({ total: value }) || "$0"
    : `$${formatCompactNumber(value)}`;
}

/**
 * Plot daily spend per active person next to the daily split of spend
 * between people and overhead, which is Turns with no verified person,
 * split by Automation runs, Events in a person's Conversation, and other.
 * People spend is active people times the mean, so the two charts show
 * whether spend grows with people, with use per person, or with overhead.
 */
export function PersonSpendCharts(props: {
  days: readonly PersonSpendDay[];
  range: TimeRangeDays;
}) {
  const [mode, setMode] = useState<"dollars" | "share">("dollars");
  const data: Point[] = props.days
    .slice(-Math.max(props.range, MIN_DAYS))
    .map((day) => {
      const total = dayTotal(day);
      return {
        ...day,
        mean: day.people ? day.personCostUsd / day.people : null,
        automationShare: share(day.automationCostUsd, total),
        eventShare: share(day.eventCostUsd, total),
        otherShare: share(day.otherCostUsd, total),
        personShare: share(day.personCostUsd, total),
      };
    });
  const keys = data.map((day) => day.date);
  const personDays = data.reduce((total, day) => total + day.people, 0);
  const periodCost = (key: ActorKey) =>
    data.reduce((total, day) => total + actorCost(day, key), 0);
  const actorTotals: Record<ActorKey, number> = {
    person: periodCost("person"),
    automation: periodCost("automation"),
    event: periodCost("event"),
    other: periodCost("other"),
  };
  const periodTotal = ACTOR_KEYS.reduce(
    (total, key) => total + actorTotals[key],
    0,
  );
  const periodMean = personDays ? actorTotals.person / personDays : null;
  const meanMaximum = Math.max(
    Number.EPSILON,
    ...data.map((day) => day.mean ?? 0),
  );
  const peopleMaximum = Math.max(1, ...data.map((day) => day.people));
  const spendMaximum = Math.max(Number.EPSILON, ...data.map(dayTotal));
  return (
    // Each header grows to the taller one, so both plots start at the same
    // height.
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="flex flex-col">
        <ChartHeader
          className="grow content-start"
          description="Daily spend of verified people over the people active that day."
          title="Spend per person"
          trailing={
            <ChartLegend
              ariaLabel="Spend per person series"
              inline
              items={[
                {
                  ...PER_PERSON.mean,
                  key: "mean",
                  value: `${formatCost(periodMean)} / day`,
                },
                { ...PER_PERSON.people, key: "people" },
              ]}
            />
          }
        />
        <div className="px-2 py-2">
          <ChartContainer
            className="aspect-auto h-38 w-full"
            config={PER_PERSON}
          >
            <ComposedChart
              aria-label="Daily mean spend per active person"
              data={data}
              margin={activityChartMargin}
              role="img"
            >
              <CartesianGrid strokeDasharray="3 5" vertical={false} />
              <ActivityChartYAxis
                format={formatAxisCost}
                maximum={meanMaximum}
              />
              {/* Bars show the head count on their own hidden scale. */}
              <YAxis domain={[0, peopleMaximum]} hide yAxisId="people" />
              <ActivityChartXAxis keys={keys} />
              <ChartTooltip
                content={
                  <ActivityChartTooltipContent
                    rows={(day: Point) => [
                      ["Mean per person", formatCost(day.mean)],
                      [
                        "Median per person",
                        formatCost(day.medianPersonCostUsd),
                      ],
                      ["Active people", formatCompactNumber(day.people)],
                    ]}
                  />
                }
              />
              <Bar
                dataKey="people"
                fill="var(--color-people)"
                fillOpacity={0.25}
                isAnimationActive={false}
                maxBarSize={8}
                radius={1.5}
                yAxisId="people"
              />
              <Line
                connectNulls
                dataKey="mean"
                dot={false}
                isAnimationActive={false}
                stroke="var(--color-mean)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                type="linear"
              />
            </ComposedChart>
          </ChartContainer>
        </div>
      </Card>
      <Card className="flex flex-col">
        <ChartHeader
          className="grow content-start"
          description="Overhead is spend with no verified person. Events are Turns that an Event, such as a Watch, started in a person's Conversation."
          title="Spend by Actor"
          trailing={
            <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
              <ChartLegend
                ariaLabel="Spend by Actor series"
                inline
                items={ACTOR_KEYS.map((key) => ({
                  ...BY_ACTOR[key],
                  key,
                  value: `${formatCost(actorTotals[key])} · ${formatShare(share(actorTotals[key], periodTotal))}`,
                }))}
              />
              <ToggleGroup
                aria-label="Spend by Actor display"
                onValueChange={([next]) => {
                  if (next) setMode(next);
                }}
                value={[mode]}
              >
                <ToggleGroupItem value="dollars">Dollars</ToggleGroupItem>
                <ToggleGroupItem value="share">Percent</ToggleGroupItem>
              </ToggleGroup>
            </div>
          }
        />
        <div className="px-2 py-2">
          <ChartContainer className="aspect-auto h-38 w-full" config={BY_ACTOR}>
            <ComposedChart
              aria-label={
                mode === "share"
                  ? "Daily share of model spend by Actor"
                  : "Daily model spend by Actor"
              }
              data={data}
              margin={activityChartMargin}
              role="img"
            >
              <CartesianGrid strokeDasharray="3 5" vertical={false} />
              <ActivityChartYAxis
                format={
                  mode === "share" ? (value) => `${value}%` : formatAxisCost
                }
                maximum={mode === "share" ? 100 : spendMaximum}
              />
              <ActivityChartXAxis keys={keys} />
              <ChartTooltip
                content={
                  <ActivityChartTooltipContent
                    rows={(day: Point) =>
                      ACTOR_KEYS.map((key) => [
                        BY_ACTOR[key].label,
                        `${formatCost(actorCost(day, key))} · ${formatShare(day[`${key}Share`])}`,
                      ])
                    }
                  />
                }
              />
              {ACTOR_KEYS.map((key) => (
                <Area
                  dataKey={mode === "share" ? `${key}Share` : `${key}CostUsd`}
                  fill={`var(--color-${key})`}
                  fillOpacity={0.2}
                  isAnimationActive={false}
                  key={key}
                  stackId="spend"
                  stroke={`var(--color-${key})`}
                  strokeWidth={1.5}
                  type="linear"
                />
              ))}
            </ComposedChart>
          </ChartContainer>
        </div>
      </Card>
    </div>
  );
}
