import * as z from "zod";
import { throwApiError } from "@/operations/http";
import {
  defineOperation,
  type SignedInOperation,
  readAnnotations,
} from "@/operations/operation";
import {
  locationDetailReportSchema,
  locationDirectoryReportSchema,
  locationParamsSchema,
} from "../schema/location";
import {
  readLocationDetailFromSql,
  readLocationDirectoryFromSql,
} from "./query";

export const listLocationsOperation = defineOperation({
  name: "listLocations",
  description: "List the locations of the people in the directory.",
  input: z.object({}),
  output: locationDirectoryReportSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) =>
    await readLocationDirectoryFromSql(app.sql.db()),
  api: { method: "GET", path: "/api/locations" },
});

export const getLocationOperation = defineOperation({
  name: "getLocation",
  description: "Read one location and the people in it.",
  input: locationParamsSchema,
  output: locationDetailReportSchema,
  annotations: readAnnotations,
  run: async (viewer, { locationId }, { app }) => {
    const report = await readLocationDetailFromSql(
      app,
      app.sql.db(),
      locationId,
      { viewer },
    );
    if (!report) throwApiError(404, "Location not found.");
    return report;
  },
  api: { method: "GET", path: "/api/locations/:locationId" },
});

export const locationOperations: readonly SignedInOperation[] = [
  listLocationsOperation,
  getLocationOperation,
];
