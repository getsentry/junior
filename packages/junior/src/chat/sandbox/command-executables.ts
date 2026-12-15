const MAX_EXECUTABLES = 20;
const EXECUTABLE_RE = /^[A-Za-z0-9._+-]{1,64}$/;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SEPARATORS = new Set([";", "&", "|", "\n", "(", ")", "{", "}", "`"]);
const DURATION_RE = /^\d+(\.\d+)?[smhd]?$/;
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
    if (char === "#" && (current === "" || /\s$/.test(current))) {
      const end = command.indexOf("\n", index);
      if (end === -1) break;
      index = end - 1;
      continue;
    }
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
