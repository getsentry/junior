---
title: Google Groups Access
description: Let only the members of Google Workspace groups use Junior.
type: tutorial
summary: Sync the members of Google Workspace groups with workload identity federation, and set allowedGroups so that only those members can use Junior.
prerequisites:
  - /extend/workload-identity/
  - /reference/config-and-env/
related:
  - /concepts/security-and-authority/
  - /reference/config-and-env/
---

Use `allowedGroups` when only some people in your domain should use Junior. For example, a security app can trust only the members of `team-security@example.com`.

The `googleGroupsPlugin` from `@sentry/junior-google` reads the members of each group in `allowedGroups` and [`guardian.credentialProbingGroups`](/reference/config-and-env/#credential-probing-groups), and stores them in Junior's database. Members of nested groups count. Junior checks a person against these stored members. It does not call Google when a person sends a message or signs in.

The plugin gets a short-lived Google token through [workload identity federation](/extend/workload-identity/). You do not store a service account key.

## Requirements

- Google Workspace Enterprise Standard or Enterprise Plus, or Cloud Identity Premium. Google reads nested members only on these editions. On other editions, Google returns HTTP 403.
- A Junior deployment on Vercel with OIDC enabled.

## Set up Google Cloud

1. In a Google Cloud project, enable the **Cloud Identity API**.
2. Create a service account, for example `junior-groups@my-project.iam.gserviceaccount.com`. Give it no project roles.
3. Create a workload identity pool and an OIDC provider for your Vercel team. Follow steps 1 to 3 of [Set up Google Cloud](/extend/workload-identity/#set-up-google-cloud). Trust only the production environment.
4. On the service account, grant `roles/iam.workloadIdentityUser` to the workload identity principal:

   ```text title="Principal"
   principal://iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/<pool>/subject/owner:<team-slug>:project:<project-name>:environment:production
   ```

## Let the service account read the groups

The service account must be able to see every member of each group, also the members of nested groups. Do one of these in the Google Admin console:

- Assign the **Groups Reader** admin role to the service account. Go to **Account > Admin roles > Groups Reader > Admins assigned**, and add the service account email.
- Or, for each group, let the service account see its members. Add the service account to the group, and set **Who can view members** to include group members. Do the same for each nested group.

## Configure Junior

Register the plugin, and list the groups in `allowedGroups`:

```ts title="plugins.ts"
import { googleGroupsPlugin } from "@sentry/junior-google";

export const plugins = defineJuniorPlugins([
  googleGroupsPlugin({
    workloadIdentityProvider:
      "projects/123456789/locations/global/workloadIdentityPools/vercel/providers/junior",
    serviceAccount: "junior-groups@my-project.iam.gserviceaccount.com",
  }),
]);
```

```ts title="server.ts"
const { app } = await createApp({
  allowedDomains: ["example.com"],
  allowedGroups: ["team-security@example.com"],
  plugins,
});
```

The plugin asks only for the `cloud-identity.groups.readonly` scope. Commands in a Sandbox cannot use its token.

## How the sync works

Junior's heartbeat runs the sync. It reads a group again when its last sync is 15 minutes old. A person who leaves a group loses access after the next sync, and Junior can keep a trusted Slack author for up to 5 more minutes.

When a group has no successful sync in the last 2 hours, Junior trusts nobody through that group. This is also true before the first sync. Junior logs `trust.allowed_group.rejected` with `app.reason` `no_fresh_sync`, `not_member`, or `missing_email` for each rejected person. A failed sync logs `plugin.heartbeat.failed` with the Google error.

## Verify

1. Deploy, and wait for one heartbeat.
2. Mention Junior in Slack as a group member. Junior replies.
3. Mention Junior as a person on an allowed domain who is not in a group. Junior does not reply.

If members cannot use Junior, look for `plugin.heartbeat.failed`. `Google STS` or `Google IAM Credentials` in the message points to the workload identity setup. A Google HTTP 403 points to the group view permission or the Workspace edition. A Google HTTP 404 means that the group email is wrong or the service account cannot see the group.

## Next step

Read [Allowed groups](/reference/config-and-env/#allowed-groups) for every place where Junior checks the groups.
