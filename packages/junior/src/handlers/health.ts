import { healthReportSchema } from "@/reporting-schema";
import type { HealthReport } from "@/reporting-schema";

export function readHealthReport(): HealthReport {
  return healthReportSchema.parse({
    status: "ok",
    service: "junior",
    timestamp: new Date().toISOString(),
  });
}

export function GET(): Response {
  return Response.json(readHealthReport());
}
