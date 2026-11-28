// The env file format Compose reads (KEY=VALUE lines, # comments) and the
// ${VAR}, ${VAR:-default} and ${VAR-default} interpolation it applies to
// compose.yaml.

/** Parses env-file text into a Map of KEY -> { value, line }. */
export function parseEnvFile(text) {
  const entries = new Map();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) return;
    let value = match[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    entries.set(match[1], { value, line: index + 1 });
  });
  return entries;
}

/** Applies Compose interpolation to a string, reading variables from `vars`. */
export function interpolate(text, vars = new Map()) {
  if (typeof text !== "string") return text;
  const get = (name) => {
    const entry = vars.get(name);
    return entry === undefined ? undefined : typeof entry === "string" ? entry : entry.value;
  };
  return text.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?)([-?])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, name, colon, op, word, bare) => {
    if (whole === "$$") return "$";
    if (bare) return get(bare) ?? "";
    const value = get(name);
    const missing = colon ? value === undefined || value === "" : value === undefined;
    if (op === "-") return missing ? word : value;
    if (op === "?") return missing ? "" : value;
    return value ?? "";
  });
}
