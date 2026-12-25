export function createLease({ leaseMs, skewMs = 0, now }) {
  let expiresAt = now() + leaseMs - skewMs;
  return {
    renew() {
      expiresAt = now() + leaseMs - skewMs;
    },
    get expired() {
      return now() >= expiresAt;
    },
  };
}
