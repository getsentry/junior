export interface TestClock {
  set(nowMs: number): void;
  realNow(): number;
}

const TEST_CLOCK = Symbol.for("junior-testing.clock");

export function installTestClock(): TestClock {
  const globals = globalThis as { [TEST_CLOCK]?: TestClock };
  return (globals[TEST_CLOCK] ??= replaceDate());
}

function replaceDate(): TestClock {
  const RealDate = Date;
  const realNow = RealDate.now;
  let offsetMs = 0;
  const now = () => realNow() + offsetMs;
  const ClockDate = new Proxy(RealDate, {
    apply: () => new RealDate(now()).toString(),
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget),
    getOwnPropertyDescriptor: (target, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      return key === "now" && descriptor?.value === realNow
        ? { ...descriptor, value: now }
        : descriptor;
    },
    get: (target, key, receiver) =>
      key === "now" && target.now === realNow
        ? now
        : // oxlint-disable-next-line anti-slop/no-reflect-get
          Reflect.get(target, key, receiver),
  });
  globalThis.Date = ClockDate;
  return {
    set: (nowMs) => {
      globalThis.Date = ClockDate;
      offsetMs = nowMs - realNow();
    },
    realNow,
  };
}
