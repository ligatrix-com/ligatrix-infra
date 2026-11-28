// A reader for the YAML subset compose.yaml uses: block mappings and
// sequences, plain, single- and double-quoted scalars, one-line flow sequences
// and the empty flow mapping `{}`. Anything outside that subset (anchors,
// aliases, tags, block scalars, several documents, tabs in indentation,
// duplicate keys) is refused with its line number rather than read wrongly,
// so a check built on this reader never passes a file it did not understand.

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `line ${line}: ${message}` : message);
    this.name = "YamlError";
    this.line = line;
  }
}

const LINES = new WeakMap();

/** The 1-based line a mapping key was read from, or undefined. */
export function lineOf(mapping, key) {
  return mapping && typeof mapping === "object" ? LINES.get(mapping)?.get(key) : undefined;
}

const isItem = (content) => content === "-" || content.startsWith("- ");

/** Index of the quote that closes the string opening at `start`, or -1. */
function closingQuote(text, start) {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    if (quote === '"' && text[i] === "\\") {
      i += 1;
    } else if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") {
        i += 1;
      } else {
        return i;
      }
    }
  }
  return -1;
}

function stripComment(text, line) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      if (i > 0 && !/[\s[,:]/.test(text[i - 1])) continue; // a quote inside a plain scalar
      const end = closingQuote(text, i);
      if (end === -1) throw new YamlError("unterminated quoted string (multi-line strings are not supported)", line);
      i = end;
    } else if (ch === "#" && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i);
    }
  }
  return text;
}

function quoted(text, line) {
  const end = closingQuote(text, 0);
  if (end === -1) throw new YamlError("unterminated quoted string", line);
  const body = text.slice(0, end + 1);
  let value;
  if (text[0] === "'") {
    value = body.slice(1, -1).replaceAll("''", "'");
  } else {
    try {
      value = JSON.parse(body);
    } catch {
      throw new YamlError(`unsupported escape in ${body}`, line);
    }
  }
  return { value, end };
}

const UNSUPPORTED = { "&": "anchors are", "*": "aliases are", "!": "tags are", "|": "block scalars are", ">": "block scalars are" };

function plain(text, line) {
  if (/^[&*!|>%@`]/.test(text)) {
    throw new YamlError(`${UNSUPPORTED[text[0]] ?? `scalars starting with ${text[0]} are`} not supported`, line);
  }
  if (/^(true|True|TRUE)$/.test(text)) return true;
  if (/^(false|False|FALSE)$/.test(text)) return false;
  if (/^(null|Null|NULL|~)$/.test(text)) return null;
  if (/^[-+]?[0-9]+$/.test(text)) return Number(text);
  if (/^[-+]?(\.[0-9]+|[0-9]+\.[0-9]*)([eE][-+]?[0-9]+)?$/.test(text)) return Number(text);
  return text;
}

function flowSequence(text, line) {
  const items = [];
  let i = 1;
  const skip = () => {
    while (text[i] === " ") i += 1;
  };
  skip();
  if (text[i] === "]") return { value: items, end: i };
  for (;;) {
    skip();
    const ch = text[i];
    if (ch === undefined) throw new YamlError("unterminated flow sequence (it must close on its line)", line);
    if (ch === "[" || ch === "{") throw new YamlError("nested flow collections are not supported", line);
    if (ch === '"' || ch === "'") {
      const { value, end } = quoted(text.slice(i), line);
      items.push(value);
      i += end + 1;
    } else {
      let j = i;
      while (j < text.length && text[j] !== "," && text[j] !== "]") j += 1;
      const raw = text.slice(i, j).trim();
      if (raw === "") throw new YamlError("empty item in flow sequence", line);
      items.push(plain(raw, line));
      i = j;
    }
    skip();
    if (text[i] === ",") {
      i += 1;
    } else if (text[i] === "]") {
      return { value: items, end: i };
    } else {
      throw new YamlError("expected , or ] in flow sequence", line);
    }
  }
}

function scalar(text, line) {
  let value;
  let end;
  if (text[0] === '"' || text[0] === "'") {
    ({ value, end } = quoted(text, line));
  } else if (text[0] === "[") {
    ({ value, end } = flowSequence(text, line));
  } else if (text[0] === "{") {
    if (!/^\{\s*\}$/.test(text)) throw new YamlError("only the empty flow mapping {} is supported", line);
    const empty = {};
    LINES.set(empty, new Map());
    return empty;
  } else {
    return plain(text, line);
  }
  if (text.slice(end + 1).trim() !== "") throw new YamlError(`unexpected text after ${text.slice(0, end + 1)}`, line);
  return value;
}

/** Splits `key: rest`. Returns null when the text is not a mapping entry. */
function splitKey(text, line) {
  if (text[0] === '"' || text[0] === "'") {
    const end = closingQuote(text, 0);
    if (end === -1) return null;
    const after = text.slice(end + 1);
    if (!/^:(\s|$)/.test(after)) return null;
    return { key: quoted(text, line).value, rest: after.slice(1).trim() };
  }
  const match = /:(\s|$)/.exec(text);
  if (!match) return null;
  const key = text.slice(0, match.index).trim();
  if (key === "" || /^[[\]{},#&*!|>%@`?]/.test(key)) return null;
  return { key, rest: text.slice(match.index + 1).trim() };
}

function setKey(target, lines, key, value, line) {
  if (Object.prototype.hasOwnProperty.call(target, key)) throw new YamlError(`duplicate key "${key}"`, line);
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  lines.set(key, line);
}

function block(state, indent) {
  return isItem(state.lines[state.i].content) ? sequence(state, indent) : mapping(state, indent);
}

function mapping(state, indent) {
  const result = {};
  const lines = new Map();
  LINES.set(result, lines);
  while (state.i < state.lines.length) {
    const line = state.lines[state.i];
    if (line.indent < indent) break;
    if (line.indent > indent) throw new YamlError("unexpected indentation", line.n);
    if (isItem(line.content)) throw new YamlError("a list item where a key was expected", line.n);
    const entry = splitKey(line.content, line.n);
    if (!entry) throw new YamlError(`expected "key: value", found "${line.content}"`, line.n);
    state.i += 1;
    let value = null;
    if (entry.rest !== "") {
      value = scalar(entry.rest, line.n);
    } else {
      const next = state.lines[state.i];
      if (next && next.indent > indent) value = block(state, next.indent);
      else if (next && next.indent === indent && isItem(next.content)) value = sequence(state, indent);
    }
    setKey(result, lines, entry.key, value, line.n);
  }
  return result;
}

function sequence(state, indent) {
  const result = [];
  while (state.i < state.lines.length) {
    const line = state.lines[state.i];
    if (line.indent < indent || !isItem(line.content)) break;
    if (line.indent > indent) throw new YamlError("unexpected indentation", line.n);
    const rest = line.content.slice(1).replace(/^ +/, "");
    const offset = line.content.length - rest.length;
    if (rest === "") {
      state.i += 1;
      const next = state.lines[state.i];
      result.push(next && next.indent > indent ? block(state, next.indent) : null);
    } else if (isItem(rest)) {
      throw new YamlError("nested inline lists (- - item) are not supported", line.n);
    } else if (splitKey(rest, line.n)) {
      state.lines[state.i] = { indent: indent + offset, content: rest, n: line.n };
      result.push(mapping(state, indent + offset));
    } else {
      result.push(scalar(rest, line.n));
      state.i += 1;
    }
  }
  return result;
}

/** Parses one YAML document of the supported subset. */
export function parseYaml(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const n = index + 1;
    if (/^\s*$/.test(raw)) return;
    const lead = /^[ \t]*/.exec(raw)[0];
    if (lead.includes("\t")) throw new YamlError("tab in indentation", n);
    const content = stripComment(raw.slice(lead.length), n).trimEnd();
    if (content === "") return;
    if (/^(---|\.\.\.)(\s|$)/.test(content)) throw new YamlError("document markers and multiple documents are not supported", n);
    if (content.startsWith("%")) throw new YamlError("directives are not supported", n);
    if (content.startsWith("? ")) throw new YamlError("complex keys are not supported", n);
    lines.push({ indent: lead.length, content, n });
  });
  if (lines.length === 0) return null;
  if (lines[0].indent !== 0) throw new YamlError("the document must start at column 1", lines[0].n);
  if (lines.length === 1 && !isItem(lines[0].content) && !splitKey(lines[0].content, lines[0].n)) {
    return scalar(lines[0].content, lines[0].n);
  }
  const state = { lines, i: 0 };
  const value = block(state, 0);
  if (state.i < lines.length) throw new YamlError("unexpected indentation", lines[state.i].n);
  return value;
}
