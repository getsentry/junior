/** Own the operations that read the location directory. */
import * as z from "zod";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  locationDetailReportSchema,
  locationDirectoryReportSchema,
  locationParamsSchema,
} from "../schema/location";
import {
  readLocationDetailFromSql,
  readLocationDirectoryFromSql,
} from "./query";

const readOnly = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** List the locations of the people in the directory. */
export const listLocationsOperation = defineOperation({
  name: "listLocations",
  description: "List the locations of the people in the directory.",
  input: z.object({}),
  output: locationDirectoryReportSchema,
  annotations: readOnly,
  run: async (_viewer, _input, { app }) =>
    await readLocationDirectoryFromSql(app.sql.db()),
  api: { method: "GET", path: "/api/locations" },
});

/** Read one location and the people in it. */
export const getLocationOperation = defineOperation({
  name: "getLocation",
  description: "Read one location and the people in it.",
  input: locationParamsSchema,
  output: locationDetailReportSchema,
  annotations: readOnly,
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

/** Every location operation. */
export const locationOperations: readonly SignedInOperation[] = [
  listLocationsOperation,
  getLocationOperation,
];
