/**
 * Which `bash` commands skip Guardian (`sandbox-boundary`): a command that
 * code can prove only reads files in the Sandbox. Anything the parser does
 * not understand goes to review, so a miss costs latency, never safety.
 */
// The `shell-quote` index types patch the global `Array#join` type; this
// subpath has the parser without that.
import parse from "shell-quote/parse.js";

type Token = parse.ParseEntry | { op: "var"; key: string };

// Shell syntax that shell-quote reads differently from bash, or that runs
// another command: substitution, process substitution, ANSI-C and locale
// quoting, heredocs, and a second line.
const UNPARSED_SHELL = /[`\n\r]|\$[('"{]|[<>]\(|<</;

// Words and places that point at credentials, so `credential_probing`
// stays with Guardian, also for a plain `cat` or `grep`: credential names,
// the home directory, and system directories outside the workspace.
const CREDENTIAL_WORDS =
  /secret|token|passw|credential|cookie|session|auth|bearer|api[-_]?key|private|\.env|environ|\.ssh|id_(?:rsa|dsa|ecdsa|ed25519)|\.pem|\.key\b|\.p12|\.pfx|\.netrc|\.npmrc|\.pypirc|\.aws|\.gnupg|\.kube|\.docker|\.config|hosts\.yml|~|\/(?:proc|home|root|etc|run|var)\b/i;

const CONTROL_OPS = new Set(["|", "&&", "||", ";"]);

/** Programs that only read, whatever their arguments. */
const READ_PROGRAMS = new Set([
  "basename",
  "cat",
  "cd",
  "column",
  "cut",
  "df",
  "diff",
  "dirname",
  "du",
  "echo",
  "egrep",
  "fgrep",
  "grep",
  "head",
  "ls",
  "nl",
  "pwd",
  "readlink",
  "realpath",
  "stat",
  "tail",
  "tr",
  "true",
  "wc",
  "which",
]);

// `find` options that run a program, delete, or write a file.
const FIND_WRITE_OPTIONS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-ok",
  "-okdir",
]);

// One `sed -n` print script: a line, a range, or a regex address.
const SED_ADDRESS = String.raw`(?:\d+|\$|/(?:[^/\\]|\\.)*/)`;
const SED_PRINT = new RegExp(
  String.raw`^\s*${SED_ADDRESS}(?:\s*,\s*${SED_ADDRESS})?\s*p\s*$`,
);

/** Whether one simple command, split into words, only reads. */
function readsOnly([program, ...args]: string[]): boolean {
  if (program === undefined) {
    return false;
  }
  if (READ_PROGRAMS.has(program)) {
    return true;
  }
  switch (program) {
    case "find":
      return !args.some((arg) => FIND_WRITE_OPTIONS.has(arg));
    case "rg":
      // `--pre` and `--hostname-bin` run a program.
      return !args.some((arg) => /^--(?:pre|hostname-bin)/.test(arg));
    case "sort":
      // `-o` writes a file and `--compress-program` runs one.
      return !args.some((arg) => /^-[^-]*o|^--(?:o|c)/.test(arg));
    case "uniq":
      // A second file operand is the output file, so allow flags only.
      return args.every((arg) => arg.startsWith("-"));
    case "jq":
      // `env` and `$ENV` print the environment.
      return !args.some((arg) => /env/i.test(arg));
    case "sed":
      return sedPrintsOnly(args);
    default:
      return false;
  }
}

/**
 * `sed -n` with print scripts only, so no `w`, `e`, or `-i`. GNU sed reads
 * options after operands too, so every option must be `-n`, `-E`, or `-r`.
 */
function sedPrintsOnly(args: string[]): boolean {
  const options = args.filter((arg) => arg.startsWith("-"));
  if (!args.includes("-n") || !options.every((arg) => /^-[nEr]+$/.test(arg))) {
    return false;
  }
  const [script] = args.filter((arg) => !arg.startsWith("-"));
  return (
    script !== undefined &&
    script.split(";").every((part) => SED_PRINT.test(part))
  );
}

/**
 * Split shell-quote tokens into simple commands. Returns undefined for any
 * token that is not a word, a control operator, or a redirect that only
 * reads or discards.
 */
function simpleCommands(tokens: Token[]): string[][] | undefined {
  const commands: string[][] = [[]];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const current = commands.at(-1)!;
    if (typeof token === "string") {
      current.push(token);
      continue;
    }
    if ("comment" in token || token.op === "var") {
      return undefined;
    }
    if (token.op === "glob") {
      current.push(token.pattern);
      continue;
    }
    if (CONTROL_OPS.has(token.op)) {
      commands.push([]);
      continue;
    }
    const target = tokens[index + 1];
    if (typeof target !== "string" || !safeRedirect(token.op, target)) {
      return undefined;
    }
    // A file descriptor number before a redirect belongs to it, as in `2>&1`.
    if (/^\d$/.test(current.at(-1) ?? "")) {
      current.pop();
    }
    index++;
  }
  return commands;
}

function safeRedirect(op: string, target: string): boolean {
  switch (op) {
    case "<":
      return true;
    case ">":
    case ">>":
      return target === "/dev/null";
    case ">&":
      return target === "1" || target === "2";
    default:
      return false;
  }
}

/**
 * Whether code can prove that a `bash` call only reads files in the
 * Sandbox, so it needs no Guardian review. Network, writes, other programs,
 * expansions, and credential-like words all return false.
 */
export function isReadOnlyBashCall(input: Record<string, unknown>): boolean {
  const { command, cwd } = input;
  if (typeof command !== "string" || UNPARSED_SHELL.test(command)) {
    return false;
  }
  if (CREDENTIAL_WORDS.test(command)) {
    return false;
  }
  if (
    cwd !== undefined &&
    (typeof cwd !== "string" || CREDENTIAL_WORDS.test(cwd))
  ) {
    return false;
  }
  // The env function makes `$VAR` a token instead of text.
  const tokens: Token[] = parse(command, (key) => ({ op: "var", key }));
  const commands = simpleCommands(tokens);
  return (
    commands !== undefined &&
    commands.every((words) => words.length > 0 && readsOnly(words))
  );
}
