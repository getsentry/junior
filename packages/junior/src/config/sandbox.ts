import * as z from "zod";
import { toOptionalTrimmed } from "@/config/optional-string";
import { optionCheck, type Env } from "@/config/fields";

const DEFAULT_SNAPSHOT_FLOATING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const sandboxSchema = z
  .strictObject({
    provider: z.enum(["vercel", "docker"]).default("vercel"),
    vcpus: z
      .custom<number>(
        (value) => Number.isSafeInteger(value) && Number(value) > 0,
        optionCheck("sandbox.vcpus must be a positive integer"),
      )
      .optional(),
    keepAliveMs: z.number().default(0),
    docker: z
      .strictObject({
        host: z.string().optional(),
        dir: z.string().optional(),
        extraCaCertsFile: z.string().optional(),
      })
      .prefault({}),
    vercel: z
      .strictObject({
        token: z.string().optional(),
        teamId: z.string().optional(),
        projectId: z.string().optional(),
      })
      .prefault({}),
    snapshot: z
      .strictObject({
        floatingMaxAgeMs: z
          .number()
          .default(DEFAULT_SNAPSHOT_FLOATING_MAX_AGE_MS),
        rebuildEpoch: z.string().default(""),
      })
      .prefault({}),
  })
  .prefault({});

export const sandboxEnvNames: Record<string, string> = {
  "sandbox.provider": "JUNIOR_SANDBOX_PROVIDER",
};

function parseVcpus(rawValue: string | undefined): number | undefined {
  const value = rawValue?.trim();
  if (!value || !/^\d+$/.test(value)) {
    return undefined;
  }
  const vcpus = Number(value);
  return Number.isSafeInteger(vcpus) && vcpus > 0 ? vcpus : undefined;
}

function parseKeepAliveMs(rawValue: string | undefined): number {
  const parsed = Number.parseInt(rawValue ?? "0", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function parseFloatingMaxAgeMs(rawValue: string | undefined): number {
  if (!rawValue?.trim()) {
    return DEFAULT_SNAPSHOT_FLOATING_MAX_AGE_MS;
  }
  const parsed = Number.parseInt(rawValue, 10);
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_SNAPSHOT_FLOATING_MAX_AGE_MS;
}

export function readSandboxEnv(env: Env): z.input<typeof sandboxSchema> {
  return {
    provider:
      env["JUNIOR_SANDBOX_PROVIDER"]?.trim().toLowerCase() === "docker"
        ? "docker"
        : undefined,
    vcpus: parseVcpus(env["SANDBOX_VCPUS"]),
    keepAliveMs: parseKeepAliveMs(env["VERCEL_SANDBOX_KEEPALIVE_MS"]),
    docker: {
      host: env["DOCKER_HOST"]?.trim() || undefined,
      dir: env["JUNIOR_DOCKER_SANDBOX_DIR"]?.trim() || undefined,
      extraCaCertsFile:
        env["JUNIOR_DOCKER_SANDBOX_EXTRA_CA_CERTS"]?.trim() || undefined,
    },
    vercel: {
      token: toOptionalTrimmed(env["VERCEL_TOKEN"]),
      teamId: toOptionalTrimmed(env["VERCEL_TEAM_ID"]),
      projectId: toOptionalTrimmed(env["VERCEL_PROJECT_ID"]),
    },
    snapshot: {
      floatingMaxAgeMs: parseFloatingMaxAgeMs(
        env["SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS"],
      ),
      rebuildEpoch: env["SANDBOX_SNAPSHOT_REBUILD_EPOCH"]?.trim() ?? "",
    },
  };
}
