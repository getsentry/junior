import { spawn } from "node:child_process";

const VERIFICATION_CODE = /\b[0-9A-F]{4}(?:-[0-9A-F]{4}){2}\b/;

export type AcpSignIn = (request: {
  message?: string | undefined;
  url: string;
}) => Promise<void>;

export function signInLogLine(request: {
  message?: string | undefined;
  url: string;
}): string {
  const code = request.message?.match(VERIFICATION_CODE)?.[0];
  return `Sign in at ${request.url}${code ? ` with verification code ${code}` : ""}`;
}

function launch(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
}

export function createDesktopSignIn(log: (line: string) => void): AcpSignIn {
  return async (request) => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error(`The sign-in URL has protocol ${url.protocol}`);
    }
    const code = request.message?.match(VERIFICATION_CODE)?.[0];
    log(signInLogLine({ ...request, url: url.href }));
    const notice = code
      ? `Enter verification code ${code}`
      : "Finish sign-in in your browser";
    if (process.platform === "darwin") {
      launch("open", [url.href]);
      launch("osascript", [
        "-e",
        `display notification "${notice}" with title "ACP sign-in"`,
      ]);
      return;
    }
    launch("xdg-open", [url.href]);
    launch("notify-send", ["ACP sign-in", notice]);
  };
}
