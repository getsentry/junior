import {
  defineJuniorPlugin,
  EgressPolicyDenied,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import {
  CLOUD_IDENTITY_DOMAIN,
  GOOGLE_GROUPS_PLUGIN,
  syncGoogleGroups,
} from "./sync";

const GROUPS_READONLY_SCOPE =
  "https://www.googleapis.com/auth/cloud-identity.groups.readonly";

export interface GoogleGroupsOptions {
  serviceAccount: string;
  workloadIdentityProvider: string;
}

export function googleGroupsPlugin(
  options: GoogleGroupsOptions,
): PluginRegistration {
  return defineJuniorPlugin({
    packageName: "@sentry/junior-google",
    manifest: {
      name: GOOGLE_GROUPS_PLUGIN,
      displayName: "Google Groups",
      description:
        "Sync the members of Google Workspace groups in allowedGroups",
      domains: [CLOUD_IDENTITY_DOMAIN],
      credentials: {
        type: "workload-identity",
        domains: [CLOUD_IDENTITY_DOMAIN],
        gcp: {
          serviceAccount: options.serviceAccount,
          workloadIdentityProvider: options.workloadIdentityProvider,
          token: "access-token",
          scopes: [GROUPS_READONLY_SCOPE],
        },
      },
    },
    hooks: {
      grantForEgress(ctx) {
        if (!ctx.request.operation) {
          throw new EgressPolicyDenied(
            "Only the group sync reads Google group members. Commands get no credential for this host.",
          );
        }
        return undefined;
      },
      async heartbeat(ctx) {
        await syncGoogleGroups(ctx);
      },
    },
  });
}
