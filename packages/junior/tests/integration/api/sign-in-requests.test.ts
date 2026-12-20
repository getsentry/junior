import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { setModelReplies } from "../../fixtures/ai-emulator";
import { settingsSignIns } from "../../fixtures/sign-in-requests";
import { linkSlackUser } from "../../fixtures/slack-user";
import { resetTestEnv } from "../../fixtures/stub-env";
import { ACTOR, type TurnHarness } from "../../fixtures/turn-harness";
import {
  bashCallReply,
  createSignInHarness,
  PROVIDER,
  resetSignInTest,
} from "../../fixtures/turn-sign-in";

const EMAIL = "person@example.com";

let app: AppContext;
let harness: TurnHarness;

async function signedIn() {
  return await settingsSignIns(harness.withAppQueue(app), EMAIL);
}

async function waitForSignIn(userId: string = ACTOR.userId) {
  const { turnId } = await harness.send({
    text: "List my issues.",
    ...(userId === ACTOR.userId
      ? undefined
      : {
          actor: { ...ACTOR, userId },
          actorIdentityId: await harness.addActor(),
        }),
  });
  await harness.runUntilIdle();
  return {
    threadId: harness.threadId,
    turnId,
    kind: "plugin",
    provider: PROVIDER,
  } as const;
}

describe("sign-in requests API", () => {
  beforeEach(async () => {
    app = await resetSignInTest();
    harness = await createSignInHarness(app);
    await linkSlackUser(app, EMAIL, ACTOR.userId);
    await setModelReplies([bashCallReply("call-1"), bashCallReply("call-2")]);
  });
  afterEach(() => resetTestEnv());

  it("shows and connects only the viewer's own wait in a shared Thread", async () => {
    const mine = await waitForSignIn();
    const theirs = await waitForSignIn("U456");
    const settings = await signedIn();

    await expect(settings.list()).resolves.toEqual([
      expect.objectContaining(mine),
    ]);
    for (const key of [
      theirs,
      { ...mine, kind: "mcp" as const },
      { ...mine, provider: "missing" },
    ]) {
      expect((await settings.connect(key)).status).toBe(404);
    }
    await expect(harness.turn(theirs.turnId)).resolves.toMatchObject({
      state: "waiting",
    });
  });

  it("refuses a connect that is not sent as JSON", async () => {
    const key = await waitForSignIn();
    const settings = await signedIn();

    const response = await settings.connect(key, "text/plain");

    expect(response.status).toBe(415);
    await expect(settings.list()).resolves.toHaveLength(1);
  });
});
