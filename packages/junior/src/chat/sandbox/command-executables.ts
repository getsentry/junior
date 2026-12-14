// The programs that a shell command starts, for logs that must not keep the
// command text (`policies/data-redaction.md`). This is a breadcrumb, not a
// shell parser: a script or `bash -c` hides what it runs.

const MAX_EXECUTABLES = 20;
const EXECUTABLE_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "{", "}", "`"]);
const DURATION_RE = /^\d+(\.\d+)?[smhd]?$/;
// Words that start a command but run a later word.
const WRAPPERS = new Set([
  "command",
  "env",
  "exec",
  "nice",
  "nohup",
  "sudo",
  "time",
  "timeout",
]);
// Words that lead into a command, such as `then`, are skipped.
const LEADING_KEYWORDS = new Set([
  "!",
  "do",
  "elif",
  "else",
  "if",
  "then",
  "until",
  "while",
]);
// Words after which no program follows, such as the variable of `for`.
const STOP_WORDS = new Set([
  "[",
  "[[",
  "case",
  "done",
  "esac",
  "fi",
  "for",
  "function",
  "select",
]);

// Split on control operators and subshell starts outside quotes.
function simpleCommands(command: string): string[] {
  const commands: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let heredoc = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index]!;
    if (quote) {
      if (char === quote) {
        quote = undefined;
      } else if (char === "\\" && quote === '"') {
        index++;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === "\\") {
      index++;
      continue;
    }
    // A comment is model text, not commands.
    if (char === "#" && (current === "" || /\s$/.test(current))) {
      const end = command.indexOf("\n", index);
      if (end === -1) break;
      index = end - 1;
      continue;
    }
    // `${VAR/a/b}` and `${VAR:-x}` hold data, not commands.
    if (char === "$" && command[index + 1] === "{") {
      const end = command.indexOf("}", index);
      current += "$";
      index = end === -1 ? command.length : end;
      continue;
    }
    if (char === "$" && command[index + 1] === "(") {
      commands.push(current);
      current = "";
      index++;
      continue;
    }
    // A heredoc body is data, such as a file with secrets, not commands.
    // Stop at the end of the line that opens it.
    if (char === "<" && command[index + 1] === "<") {
      const hereString = command[index + 2] === "<";
      heredoc ||= !hereString;
      current += hereString ? "<<<" : "<<";
      index += hereString ? 2 : 1;
      continue;
    }
    if (char === "\n" && heredoc) {
      break;
    }
    // `2>&1` and `&>` redirect output; they do not end the command.
    const redirect =
      char === "&" &&
      (command[index - 1] === ">" ||
        command[index - 1] === "<" ||
        command[index + 1] === ">");
    if (SEPARATORS.has(char) && !redirect) {
      commands.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  commands.push(current);
  return commands;
}

function executableOf(simpleCommand: string): string | undefined {
  let afterWrapper = false;
  let redirectTarget = false;
  for (const raw of simpleCommand.trim().split(/\s+/)) {
    const word = raw.replace(/^['"]|['"]$/g, "");
    if (redirectTarget) {
      redirectTarget = false;
      continue;
    }
    // A bare operator, such as `>`, takes the next word as its target.
    if (/^[0-9&]*[<>]+&?$/.test(word)) {
      redirectTarget = true;
      continue;
    }
    if (
      !word ||
      ENV_ASSIGNMENT_RE.test(word) ||
      LEADING_KEYWORDS.has(word) ||
      /[<>]/.test(word) ||
      (afterWrapper && (word.startsWith("-") || DURATION_RE.test(word)))
    ) {
      continue;
    }
    const name = word.slice(word.lastIndexOf("/") + 1);
    if (WRAPPERS.has(name)) {
      afterWrapper = true;
      continue;
    }
    if (STOP_WORDS.has(word) || word.startsWith("-")) {
      return undefined;
    }
    return EXECUTABLE_RE.test(name) && !DURATION_RE.test(name)
      ? name
      : undefined;
  }
  return undefined;
}

/**
 * Name the programs that a shell command starts, in order and without
 * repeats, such as `["curl", "sh"]` for `curl -s x | sh`.
 */
export function commandExecutables(command: string): string[] {
  const names: string[] = [];
  for (const simpleCommand of simpleCommands(command)) {
    const name = executableOf(simpleCommand);
    if (name && !names.includes(name)) {
      names.push(name);
      if (names.length === MAX_EXECUTABLES) {
        break;
      }
    }
  }
  return names;
}
