import { describe, expect, it } from "vitest";
import { devQueueConsumers } from "@/build/dev-queue";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { TURN_SETTLED_TOPIC } from "@/turn-steps/turn-settled-topic";
import {
  JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE,
  JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE,
  JUNIOR_TURN_ENDED_CALLBACK_ROUTE,
} from "@/deployment";

describe("the dev server's queue consumers", () => {
  it("gives each route of a topic its own consumer group", () => {
    const consumers = devQueueConsumers("http://localhost:3000", {});

    expect(
      consumers.filter((consumer) =>
        [TURN_ENDED_TOPIC, TURN_SETTLED_TOPIC].includes(consumer.topic),
      ),
    ).toEqual([
      {
        consumerGroup: "api_internal_turn_ended",
        topic: TURN_ENDED_TOPIC,
        url: `http://localhost:3000${JUNIOR_TURN_ENDED_CALLBACK_ROUTE}`,
      },
      {
        consumerGroup: "api_internal_automations_turn-ended",
        topic: TURN_SETTLED_TOPIC,
        url: `http://localhost:3000${JUNIOR_AUTOMATION_TURN_ENDED_CALLBACK_ROUTE}`,
      },
      {
        consumerGroup: "api_internal_slack_turn-ended",
        topic: TURN_SETTLED_TOPIC,
        url: `http://localhost:3000${JUNIOR_SLACK_TURN_ENDED_CALLBACK_ROUTE}`,
      },
      {
        consumerGroup: "api_internal_turn_end-tasks",
        topic: TURN_SETTLED_TOPIC,
        url: `http://localhost:3000${JUNIOR_TURN_END_TASKS_CALLBACK_ROUTE}`,
      },
    ]);
    const groups = consumers.map((consumer) => consumer.consumerGroup);
    expect(new Set(groups).size).toBe(groups.length);
  });
});
