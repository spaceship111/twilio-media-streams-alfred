const RANKS = { debug: 10, info: 20, warn: 30, error: 40 };

function format(value) {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function createLogger(level = "info") {
  const current = RANKS[level] ?? RANKS.info;
  const write = (rank, name, args) => {
    if (rank < current) return;
    const line = `${new Date().toISOString()} ${name} ${args.map(format).join(" ")}`;
    if (name === "error") console.error(line);
    else if (name === "warn") console.warn(line);
    else console.log(line);
  };
  return {
    debug: (...args) => write(RANKS.debug, "debug", args),
    info: (...args) => write(RANKS.info, "info", args),
    warn: (...args) => write(RANKS.warn, "warn", args),
    error: (...args) => write(RANKS.error, "error", args),
  };
}

export const silentLog = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
