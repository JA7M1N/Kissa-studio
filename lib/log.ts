// Server/worker logger. Not for client components.
import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: process.env.KISSA_SERVICE ?? "web" },
  redact: ["*.apiKey", "*.authorization", "*.password", "*.token"],
});
