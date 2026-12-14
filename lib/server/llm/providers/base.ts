import "server-only";
import { z } from "zod";
import { nfc } from "@/lib/text";
import type { GenerateResult, ProviderRequest } from "../types";
import { extractJson } from "../retry";
import { needsWrapping, toJsonSchema } from "../schema";

export class SchemaValidationError extends Error {
  constructor(
    message: string,
    public readonly raw: GenerateResult,
    public readonly issues: string[],
  ) {
    super(message);
    this.name = "SchemaValidationError";
  }
}

/** Shared generateStructured: native JSON schema where the provider supports it, then Zod-validate. */
export async function structuredVia<T>(
  generate: (req: ProviderRequest) => Promise<GenerateResult>,
  req: ProviderRequest,
  schema: z.ZodType<T>,
): Promise<{ data: T; raw: GenerateResult }> {
  let js = toJsonSchema(schema);
  const wrap = needsWrapping(js);
  if (wrap) {
    js = { type: "object", properties: { result: js }, required: ["result"], additionalProperties: false };
  }
  const raw = await generate({ ...req, jsonMode: true, jsonSchema: js });
  let parsed: unknown;
  try {
    parsed = extractJson(raw.text);
  } catch (err) {
    throw new SchemaValidationError(`Output was not JSON: ${(err as Error).message}`, raw, ["not_json"]);
  }
  if (wrap && parsed && typeof parsed === "object" && "result" in parsed) {
    parsed = (parsed as { result: unknown }).result;
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new SchemaValidationError("Output did not match the schema", raw, issues);
  }
  return { data: result.data, raw: { ...raw, text: nfc(raw.text) } };
}

export function jsonInstruction(req: ProviderRequest): string {
  if (!req.jsonMode) return "";
  return req.jsonSchema
    ? `\n\nRespond with a single JSON object only, matching this JSON Schema:\n${JSON.stringify(req.jsonSchema)}`
    : "\n\nRespond with a single JSON object only.";
}
