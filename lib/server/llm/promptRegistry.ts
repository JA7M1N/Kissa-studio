import "server-only";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Mustache from "mustache";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { AppError } from "../errors";
import { nfc } from "@/lib/text";

const frontMatterSchema = z.object({
  id: z.string(),
  version: z.string().regex(/^v\d+$/),
  description: z.string().optional(),
  output_schema_ref: z.string().optional(),
  model_hints: z.unknown().optional(),
});
export type PromptMeta = z.infer<typeof frontMatterSchema>;

export interface PromptTemplate extends PromptMeta {
  system: string;
  user: string;
}

export interface RenderedPrompt {
  id: string;
  version: string;
  outputSchemaRef?: string;
  system: string;
  user: string;
}

export type PromptVars = Record<string, unknown>;

const DEFAULT_DIR = () => path.join(process.cwd(), "prompts");

/** Split "---\nyaml\n---\nbody" and the body's SYSTEM:/USER: sections. */
export function parsePromptFile(source: string, file = "<inline>"): PromptTemplate {
  const m = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) throw new AppError("PROMPT_NOT_FOUND", `${file}: missing YAML front-matter`);
  const meta = frontMatterSchema.parse(parseYaml(m[1]));
  const body = m[2];
  const sys = body.match(/^SYSTEM:\s*\n?([\s\S]*?)(?=^USER:)/m);
  const usr = body.match(/^USER:\s*\n?([\s\S]*)$/m);
  if (!usr) throw new AppError("PROMPT_NOT_FOUND", `${file}: body needs a USER: section`);
  return { ...meta, system: (sys?.[1] ?? "").trim(), user: usr[1].trim() };
}

type Token = [string, string, number, number, Token[]?];

/** Names a template references, with the section path they appear under. */
function referencedNames(tokens: Token[], inSection: boolean, out: { name: string; nested: boolean }[]) {
  for (const t of tokens) {
    const [type, name, , , children] = t;
    if (type === "name" || type === "&" || type === "#" || type === "^") {
      if (name !== ".") out.push({ name: name.split(".")[0], nested: inSection });
    }
    if ((type === "#" || type === "^") && children) referencedNames(children, true, out);
  }
  return out;
}

/** Render one template. Every placeholder must be a key of `vars` (null/false allowed for sections). */
export function renderTemplate(template: string, vars: PromptVars, label: string): string {
  const tokens = Mustache.parse(template) as unknown as Token[];
  const missing = referencedNames(tokens, false, [])
    .filter((r) => !(r.name in vars))
    // Names inside a section over a list of objects resolve against the items.
    .filter((r) => !r.nested)
    .map((r) => r.name);
  if (missing.length) {
    throw new AppError("PROMPT_RENDER_FAILED", `${label}: unknown placeholder(s) ${[...new Set(missing)].join(", ")}`);
  }
  const view = Object.fromEntries(
    Object.entries(vars).map(([k, v]) => [k, v !== null && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v]),
  );
  // No HTML escaping: prompts are plain text.
  return nfc(Mustache.render(template, view, {}, { escape: (s: string) => s }));
}

export function createPromptRegistry(dir: string = DEFAULT_DIR()) {
  const cache = new Map<string, PromptTemplate>();

  function versions(feature: string): string[] {
    const fdir = path.join(dir, feature);
    if (!existsSync(fdir)) return [];
    return readdirSync(fdir)
      .filter((f) => /^v\d+\.md$/.test(f))
      .map((f) => f.replace(/\.md$/, ""))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  }

  function load(feature: string, version = "latest"): PromptTemplate {
    const v = version === "latest" ? versions(feature).at(-1) : version;
    if (!v) throw new AppError("PROMPT_NOT_FOUND", `No prompt for ${feature}`);
    const key = `${feature}@${v}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const file = path.join(dir, feature, `${v}.md`);
    if (!existsSync(file)) throw new AppError("PROMPT_NOT_FOUND", `No prompt ${feature}/${v}`);
    const tpl = parsePromptFile(readFileSync(file, "utf8"), file);
    if (tpl.id !== feature || tpl.version !== v) {
      throw new AppError("PROMPT_NOT_FOUND", `${file}: front-matter id/version must be ${feature}/${v}`);
    }
    if (process.env.NODE_ENV === "production") cache.set(key, tpl);
    return tpl;
  }

  function render(feature: string, vars: PromptVars, version = "latest"): RenderedPrompt {
    const tpl = load(feature, version);
    const label = `${tpl.id}/${tpl.version}`;
    return {
      id: tpl.id,
      version: tpl.version,
      outputSchemaRef: tpl.output_schema_ref,
      system: renderTemplate(tpl.system, vars, label),
      user: renderTemplate(tpl.user, vars, label),
    };
  }

  return { versions, load, render };
}

let defaultRegistry: ReturnType<typeof createPromptRegistry> | undefined;
export function prompts() {
  defaultRegistry ??= createPromptRegistry();
  return defaultRegistry;
}
