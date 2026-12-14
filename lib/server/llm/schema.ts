import "server-only";
import { z } from "zod";

/** JSON Schema for a Zod schema, for vendor-native structured output. */
export function toJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const js = z.toJSONSchema(schema, { target: "draft-2020-12", unrepresentable: "any" }) as Record<string, unknown>;
  delete js.$schema;
  return js;
}

/** Providers' structured output wants an object at the root; wrap arrays/primitives. */
export function needsWrapping(js: Record<string, unknown>): boolean {
  return js.type !== "object";
}
