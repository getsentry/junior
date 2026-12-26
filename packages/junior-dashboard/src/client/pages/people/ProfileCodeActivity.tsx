import type { CodePersonReport } from "@sentry/junior/api/schema";
import {
  selectTimeSeries,
  timeRangeBucketUnit,
  type TimeRangeDays,
} from "../../components/controls/TimeRangeSelector";
import { anchorTitleId } from "../../components/layout/AnchorHeading";
import { SectionIntro } from "../../components/layout/SectionIntro";
import { CodeActivityChart } from "../code/CodeActivityChart";
import { CodeSummaryCards } from "../code/CodeSummaryCards";
import { ProfileCodeChanges } from "./ProfileCodeChanges";

function hasCodeActivity(report: CodePersonReport): boolean {
  const summary = report.summary;
  return (
    report.changes.length > 0 ||
    summary.created + summary.merged + summary.closed > 0 ||
    (summary.costUsd ?? 0) > 0 ||
    report.activityDays.some((day) => day.created + day.merged + day.closed > 0)
  );
}

export function ProfileCodeActivity(props: {
  range: TimeRangeDays;
  report: CodePersonReport;
}) {
  if (!hasCodeActivity(props.report)) return null;
  return (
    <section aria-labelledby={anchorTitleId("code")} className="grid gap-4">
      <SectionIntro anchor="code" title="Code" />
      <CodeSummaryCards summary={props.report.summary} />
      <CodeActivityChart
        bucketUnit={timeRangeBucketUnit(props.range)}
        days={selectTimeSeries({
          days: props.report.activityDays,
          hours: props.report.activityHours,
          sixHours: props.report.activitySixHours,
          range: props.range,
          emptySixHour: (date) => ({
            closed: 0,
            created: 0,
            date,
            merged: 0,
          }),
        })}
        range={props.range}
      />
      {props.report.changes.length > 0 ? (
        <ProfileCodeChanges
          changes={props.report.changes}
          generatedAt={props.report.generatedAt}
        />
      ) : null}
    </section>
  );
}
