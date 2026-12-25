import type { FastifyRequest } from "fastify";

const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal", "silent"];

/** LOG_LEVEL, or warnings and errors only: a line per request fills the disk and records what was read. */
export const logLevel = (value: string | undefined) => (LEVELS.includes(value?.toLowerCase() ?? "") ? value!.toLowerCase() : "warn");

/** Fastify's logger settings. Whatever the level, a request's query string (search words, titles) is never written. */
export function loggerOptions(level: string) {
  return {
    level,
    serializers: {
      req: (req: FastifyRequest) => ({ method: req.method, url: req.url.split("?")[0], remoteAddress: req.ip }),
    },
  };
}
