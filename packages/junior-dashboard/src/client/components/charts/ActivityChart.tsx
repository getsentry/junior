import {
  cloneElement,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { ReferenceLine, usePlotArea, XAxis, YAxis } from "recharts";

import {
  Tooltip,
  TooltipContent,
  TooltipTitle,
  TooltipTrigger,
  tooltipContentVariants,
} from "../ui/tooltip";
import { cn } from "../../styles";
import { formatTime } from "../../time";

export function isActivityHourBucket(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(date);
}

export function activityBucketStartMs(date: string): number {
  return Date.parse(
    isActivityHourBucket(date) ? `${date}:00:00.000Z` : `${date}T00:00:00.000Z`,
  );
}

export function formatActivityDate(date: string): string {
  if (isActivityHourBucket(date)) {
    return formatTime(`${date}:00:00.000Z`, { hour: "numeric" });
  }
  return formatTime(`${date}T00:00:00.000Z`, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

export function formatActivityTooltipDate(date: string): string {
  if (isActivityHourBucket(date)) {
    return formatTime(`${date}:00:00.000Z`, {
      day: "numeric",
      hour: "numeric",
      month: "short",
    });
  }
  return formatActivityDate(date);
}

export function formatActivityCategoryLabel(label: string): string {
  if (isActivityHourBucket(label) || /^\d{4}-\d{2}-\d{2}$/.test(label)) {
    return formatActivityDate(label);
  }
  return label;
}

export function formatActivityCategoryTooltipLabel(label: string): string {
  if (isActivityHourBucket(label) || /^\d{4}-\d{2}-\d{2}$/.test(label)) {
    return formatActivityTooltipDate(label);
  }
  return label;
}

function activityLabelIndexes(count: number): number[] {
  if (count === 0) {
    return [];
  }
  return [...new Set([0, Math.floor((count - 1) / 2), count - 1])];
}

export function ChartAxisHtmlLabel(props: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      className={cn(
        "font-sans tabular-nums text-2xs leading-none text-dashboard-text-muted",
        props.className,
      )}
      style={props.style}
    >
      {props.children}
    </span>
  );
}

export const activityChartMargin = { bottom: 0, left: 4, right: 12, top: 12 };

export function ActivityChartXAxis(props: {
  centered?: boolean;
  dataKey?: string;
  formatLabel?(label: string): string;
  keys: readonly string[];
}) {
  const formatLabel = props.formatLabel ?? formatActivityCategoryLabel;
  const ticks = activityLabelIndexes(props.keys.length).map(
    (index) => props.keys[index]!,
  );
  const first = props.keys[0];
  const last = props.keys.at(-1);
  return (
    <XAxis
      axisLine={false}
      dataKey={props.dataKey ?? "date"}
      interval={0}
      tick={({ payload, x, y }) => {
        const value = String(payload.value);
        const anchor = props.centered
          ? "middle"
          : value === first
            ? "start"
            : value === last
              ? "end"
              : "middle";
        return (
          <text
            className="fill-dashboard-text-muted"
            dy="0.71em"
            textAnchor={anchor}
            x={x}
            y={y}
          >
            {formatLabel(value)}
          </text>
        );
      }}
      tickLine={false}
      tickMargin={8}
      ticks={ticks}
    />
  );
}

export function ActivityChartYAxis(props: {
  format?(value: number): string;
  maximum: number;
  minimum?: number;
}) {
  const minimum = props.minimum ?? 0;
  const format = props.format ?? ((value: number) => String(Math.round(value)));
  return (
    <YAxis
      axisLine={false}
      domain={[minimum, props.maximum]}
      interval={0}
      tickFormatter={format}
      tickLine={false}
      tickMargin={8}
      ticks={[
        minimum,
        minimum < 0 && props.maximum > 0 ? 0 : (minimum + props.maximum) / 2,
        props.maximum,
      ]}
      width="auto"
    />
  );
}

export function activityChartAverage(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function activityChartAverageLabel(
  average: number,
  format: (value: number) => string,
  unit = "day",
): string | undefined {
  if (!(average > 0)) return undefined;
  const formatted = format(average).trim();
  if (!formatted || /^\$?0(?:\.0+)?(?:ms)?$/i.test(formatted)) return undefined;
  return `${formatted} / ${unit}`;
}

const DEFAULT_LABEL_FONT_PX = 12;
const MIN_CHIP_WIDTH_EM = 52 / 12;

function ActivityChartAverageChip(props: {
  text: string;
  viewBox?: { width?: number; x?: number; y?: number };
}) {
  const plotArea = usePlotArea();
  const textRef = useRef<SVGTextElement>(null);
  const [fontPx, setFontPx] = useState(DEFAULT_LABEL_FONT_PX);
  useLayoutEffect(() => {
    if (!textRef.current) return;
    const size = parseFloat(getComputedStyle(textRef.current).fontSize);
    if (size > 0) setFontPx(size);
  }, []);
  const lineY = props.viewBox?.y ?? 0;
  const right = (props.viewBox?.x ?? 0) + (props.viewBox?.width ?? 0);
  const chipHeight = fontPx + 6;
  const chipWidth =
    Math.max(MIN_CHIP_WIDTH_EM, props.text.length * 0.62) * fontPx + 10;
  const above = lineY - (plotArea?.y ?? 0) > chipHeight + 4;
  const chipY = above ? lineY - chipHeight - 3 : lineY + 4;
  return (
    <g pointerEvents="none">
      <rect
        fill="var(--color-dashboard-bg-elevated)"
        fillOpacity={0.92}
        height={chipHeight}
        rx={3}
        width={chipWidth}
        x={right - chipWidth}
        y={chipY}
      />
      <text
        className="fill-dashboard-text-solid font-sans tabular-nums"
        dominantBaseline="central"
        ref={textRef}
        textAnchor="middle"
        x={right - chipWidth / 2}
        y={chipY + chipHeight / 2}
      >
        {props.text}
      </text>
    </g>
  );
}

export function ActivityChartAverageLine(props: {
  average: number;
  format(value: number): string;
  stroke?: string;
  unit?: string;
}) {
  const label = activityChartAverageLabel(
    props.average,
    props.format,
    props.unit,
  );
  if (!label) return null;
  return (
    <ReferenceLine
      aria-label={`average ${label}`}
      ifOverflow="extendDomain"
      label={<ActivityChartAverageChip text={label} />}
      stroke={props.stroke ?? "var(--color-dashboard-text-faint)"}
      strokeDasharray="4 4"
      strokeOpacity={0.85}
      strokeWidth={1.25}
      y={props.average}
    />
  );
}

type TooltipRows = ReadonlyArray<readonly [label: ReactNode, value: ReactNode]>;

export function ActivityChartTooltipContent<Datum>(props: {
  active?: boolean;
  formatLabel?(label: string): string;
  label?: unknown;
  payload?: ReadonlyArray<{ payload?: unknown }>;
  rows(datum: Datum): TooltipRows;
}) {
  const datum = props.payload?.[0]?.payload as Datum | undefined;
  if (!props.active || datum === undefined) return null;
  const formatLabel = props.formatLabel ?? formatActivityCategoryTooltipLabel;
  return (
    <div className={tooltipContentVariants()} role="status">
      <TooltipTitle>{formatLabel(String(props.label))}</TooltipTitle>
      <ActivityTooltipRows rows={props.rows(datum)} />
    </div>
  );
}

export function ActivityTooltipRows(props: { rows: TooltipRows }) {
  return (
    <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
      {props.rows.flatMap(([label, value], index) => [
        <span className="text-dashboard-text-muted" key={`${index}-label`}>
          {label}
        </span>,
        <span className="text-right text-dashboard-text" key={`${index}-value`}>
          {value}
        </span>,
      ])}
    </div>
  );
}

export function ActivityChartTooltip(props: {
  children: ReactElement;
  content: ReactNode;
  date: string;
  summary?: string;
}) {
  const dateLabel = formatActivityTooltipDate(props.date);
  const child = props.summary
    ? cloneElement(props.children, {
        "aria-label": `${dateLabel}: ${props.summary}`,
      } as never)
    : props.children;

  return (
    <Tooltip>
      <TooltipTrigger render={child} />
      <TooltipContent>
        <TooltipTitle>{dateLabel}</TooltipTitle>
        {props.content}
      </TooltipContent>
    </Tooltip>
  );
}
