export type LogLevel = "debug" | "info" | "warn" | "error";

export const LOG_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export interface Logger {
  log(level: LogLevel, msg: string, fields?: Record<string, unknown>): void;
}

export type LineWriter = (line: string, level: LogLevel) => void;

const writeToProcess: LineWriter = (line, level) => {
  (level === "warn" || level === "error" ? process.stderr : process.stdout).write(`${line}\n`);
};

/**
 * One JSON object per line: time, level, msg, then the fields. Debug and info go to
 * stdout, warn and error to stderr. Secrets and URLs that carry tokens are never passed
 * in here by this package.
 */
export function createLogger(minLevel: LogLevel = "info", write: LineWriter = writeToProcess): Logger {
  const floor = LOG_LEVELS.indexOf(minLevel);
  return {
    log(level, msg, fields = {}) {
      if (LOG_LEVELS.indexOf(level) < floor) return;
      write(JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields }), level);
    },
  };
}
