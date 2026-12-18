export function parseShellCommands(text: string): string[][] {
  const commands: string[][] = [];
  const heredocs: { delimiter: string; stripTabs: boolean }[] = [];
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let skipNextWord = false;

  const endWord = () => {
    if (inWord) {
      if (!skipNextWord) {
        words.push(word);
      }
      skipNextWord = false;
    }
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    skipNextWord = false;
    let start = 0;
    while (start < words.length && ASSIGNMENT_RE.test(words[start]!)) {
      start += 1;
    }
    if (start < words.length) {
      commands.push(words.slice(start));
    }
    words = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      const close = end === -1 ? text.length : end;
      word += text.slice(index + 1, close);
      inWord = true;
      index = close;
    } else if (char === '"') {
      inWord = true;
      for (index += 1; index < text.length && text[index] !== '"'; index += 1) {
        if (
          text[index] === "\\" &&
          DOUBLE_QUOTE_ESCAPES.has(text[index + 1]!)
        ) {
          index += 1;
        }
        word += text[index];
      }
    } else if (char === "\\") {
      index += 1;
      if (index < text.length && text[index] !== "\n") {
        word += text[index];
        inWord = true;
      }
    } else if (char === "#" && !inWord) {
      const end = text.indexOf("\n", index);
      index = (end === -1 ? text.length : end) - 1;
    } else if (char === "\n") {
      endCommand();
      for (const heredoc of heredocs.splice(0)) {
        index = skipHeredocBody(text, index, heredoc);
      }
    } else if (char === "<" || char === ">") {
      if (/^\d+$/.test(word)) {
        word = "";
        inWord = false;
      }
      endWord();
      if (text.startsWith("<<<", index)) {
        index += 2;
        skipNextWord = true;
      } else if (text.startsWith("<<", index)) {
        index += 2;
        const stripTabs = text[index] === "-";
        if (stripTabs) {
          index += 1;
        }
        while (text[index] === " " || text[index] === "\t") {
          index += 1;
        }
        let delimiter = "";
        while (index < text.length && !/[\s;&|()<>]/.test(text[index]!)) {
          if (!/['"\\]/.test(text[index]!)) {
            delimiter += text[index];
          }
          index += 1;
        }
        index -= 1;
        heredocs.push({ delimiter, stripTabs });
      } else {
        while (/[<>&|]/.test(text[index + 1] ?? "")) {
          index += 1;
        }
        skipNextWord = true;
      }
    } else if (/[;&|()`]/.test(char)) {
      if (char === "(" && word.endsWith("$")) {
        word = word.slice(0, -1);
        inWord = word.length > 0;
      }
      endCommand();
    } else if (/\s/.test(char)) {
      endWord();
    } else {
      word += char;
      inWord = true;
    }
  }
  endCommand();
  return commands;
}

const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`"]);

function skipHeredocBody(
  text: string,
  newlineIndex: number,
  heredoc: { delimiter: string; stripTabs: boolean },
): number {
  let index = newlineIndex;
  while (index < text.length) {
    const start = index + 1;
    const found = text.indexOf("\n", start);
    const end = found === -1 ? text.length : found;
    const line = text.slice(start, end);
    index = end;
    if (
      (heredoc.stripTabs ? line.replace(/^\t+/, "") : line) ===
      heredoc.delimiter
    ) {
      break;
    }
  }
  return index;
}

export interface ShellScript {
  commands: string[][];
  loop: boolean;
}

export function parseShellScript(text: string): ShellScript {
  const script: ShellScript = { commands: [], loop: false };
  addShellCommands(script, text);
  return script;
}

const SHELL_KEYWORDS = new Set([
  "!",
  "{",
  "}",
  "do",
  "done",
  "elif",
  "else",
  "fi",
  "if",
  "then",
  "time",
  "until",
  "while",
]);
const LOOP_KEYWORDS = new Set(["for", "select", "until", "while"]);
const SHELLS = new Set(["bash", "dash", "sh", "zsh"]);
const PREFIX_COMMANDS = new Set(["command", "exec", "nohup"]);
const TIMEOUT_OPTIONS_WITH_VALUE = new Set([
  "-k",
  "-s",
  "--kill-after",
  "--signal",
]);

function addShellCommands(script: ShellScript, text: string): void {
  for (const words of parseShellCommands(text)) {
    let start = 0;
    while (start < words.length && SHELL_KEYWORDS.has(words[start]!)) {
      if (LOOP_KEYWORDS.has(words[start]!)) script.loop = true;
      start += 1;
    }
    const command = unwrapCommand(words.slice(start));
    const [program] = command;
    if (program === undefined) continue;
    if (program === "for" || program === "select") {
      script.loop = true;
      continue;
    }
    const inner = SHELLS.has(program)
      ? shellScriptArgument(command)
      : undefined;
    if (inner === undefined) {
      script.commands.push(command);
    } else {
      addShellCommands(script, inner);
    }
  }
}

function unwrapCommand(words: string[]): string[] {
  let command = words;
  for (;;) {
    const [program] = command;
    if (program !== undefined && PREFIX_COMMANDS.has(program)) {
      command = command.slice(1);
    } else if (program === "env") {
      let index = 1;
      while (
        command[index]?.startsWith("-") ||
        ASSIGNMENT_RE.test(command[index] ?? "")
      ) {
        index += 1;
      }
      command = command.slice(index);
    } else if (program === "timeout") {
      let index = 1;
      while (command[index]?.startsWith("-")) {
        index += TIMEOUT_OPTIONS_WITH_VALUE.has(command[index]!) ? 2 : 1;
      }
      command = command.slice(index + 1);
    } else {
      return command;
    }
  }
}

function shellScriptArgument(command: string[]): string | undefined {
  const flag = command.findIndex(
    (word, index) => index > 0 && /^-[a-z]*c[a-z]*$/.test(word),
  );
  return flag === -1 ? undefined : command[flag + 1];
}
