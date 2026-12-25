export function createOutbox({ batchSize, send }) {
  const jobs = [];
  let cursor = 0;
  return {
    add(job) {
      jobs.push(job);
    },
    flush() {
      const batch = jobs.slice(cursor, cursor + batchSize);
      const sent = batch.filter((job) => send(job));
      cursor += sent.length;
      return sent.length;
    },
    get remaining() {
      return jobs.length - cursor;
    },
  };
}
