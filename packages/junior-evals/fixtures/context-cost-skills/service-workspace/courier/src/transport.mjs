function hash(text) {
  let value = 0x811c9dc5;
  for (const char of text) {
    value = Math.imul(value ^ char.charCodeAt(0), 0x01000193) >>> 0;
  }
  return value;
}

export function createTransport({ shard, seed }) {
  const attempts = new Map();
  const delivered = new Map();
  return {
    delivered,
    send(job) {
      const attempt = (attempts.get(job.id) ?? 0) + 1;
      attempts.set(job.id, attempt);
      const refused =
        attempt === 1 && hash(`${seed}/${shard}/${job.id}`) % 60_013 === 0;
      if (refused) return false;
      delivered.set(job.id, (delivered.get(job.id) ?? 0) + 1);
      return true;
    },
  };
}
