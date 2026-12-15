export function createSlackTsLabels(): {
  pin: (label: string, ts: string) => void;
  ts: (label: string) => string;
} {
  const tsByLabel = new Map<string, string>();
  let lastMicros = 0;
  return {
    pin: (label, ts) => {
      tsByLabel.set(label, ts);
    },
    ts: (label) => {
      const known = tsByLabel.get(label);
      if (known) return known;
      lastMicros = Math.max(Date.now() * 1000, lastMicros + 1);
      const seconds = Math.floor(lastMicros / 1_000_000);
      const micros = String(lastMicros % 1_000_000).padStart(6, "0");
      const ts = `${seconds}.${micros}`;
      tsByLabel.set(label, ts);
      return ts;
    },
  };
}
