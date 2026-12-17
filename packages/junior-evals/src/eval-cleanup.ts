import { afterEach } from "vitest";
import { drainEvalWork } from "./eval-work";

afterEach(({ task }) => drainEvalWork(task.context), 0);
