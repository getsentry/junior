import { findInErrorChain } from "@/chat/sandbox/errors";
import { DockerApiError } from "@/chat/sandbox/docker/api";
import type { SandboxErrorChecks } from "@/chat/sandbox/provider-types";

function apiError(
  error: unknown,
  match: (candidate: DockerApiError) => boolean,
): boolean {
  return findInErrorChain(
    error,
    (candidate) => candidate instanceof DockerApiError && match(candidate),
  );
}

function isMissingContainer(candidate: DockerApiError): boolean {
  return (
    (candidate.statusCode === 404 &&
      /no such container/i.test(candidate.message)) ||
    (candidate.statusCode === 409 &&
      /marked for removal|removal .*in progress/i.test(candidate.message))
  );
}

function isUnavailable(error: unknown): boolean {
  return apiError(
    error,
    (candidate) =>
      isMissingContainer(candidate) ||
      (candidate.statusCode === 409 &&
        /is not running|is paused|restarting/i.test(candidate.message)),
  );
}

function isMissing(error: unknown): boolean {
  return apiError(error, isMissingContainer);
}

function isSnapshotMissing(error: unknown): boolean {
  return apiError(
    error,
    (candidate) =>
      candidate.statusCode === 404 && /no such image/i.test(candidate.message),
  );
}

function isTransient(error: unknown): boolean {
  return findInErrorChain(error, (candidate) => {
    const code = (candidate as NodeJS.ErrnoException | null)?.code;
    return code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EPIPE";
  });
}

export const dockerSandboxErrors: SandboxErrorChecks = {
  isUnavailable,
  isMissing,
  isSnapshotMissing,
  isSnapshotting: () => false,
  isTransient,
  isCommandStreamInterrupted: () => false,
};
