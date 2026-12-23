// Server/worker logger. Not for client components.
import pino from "pino";
import { logShipper, shipTarget } from "./log-shipper";

const options: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: process.env.KISSA_SERVICE ?? "web" },
  redact: ["*.apiKey", "*.authorization", "*.password", "*.token"],
};

const target = process.env.NODE_ENV === "test" ? null : shipTarget();

/** stdout always; plus Axiom or Better Stack when configured. */
export const logger = target
  ? pino(options, pino.multistream([{ stream: process.stdout }, { stream: logShipper(target) }]))
  : pino(options);
