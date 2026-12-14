import { z } from "zod";

/** Paths under the app root that a workspace slug must not shadow. */
export const RESERVED_SLUGS = new Set([
  "api", "app", "admin", "auth", "login", "logout", "signup", "onboarding", "invite", "r",
  "settings", "new", "w", "www", "static", "public", "help", "billing", "pricing", "demo-admin",
]);

export const workspaceSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Use at least 3 characters")
  .max(40, "Use at most 40 characters")
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens")
  .refine((s) => !RESERVED_SLUGS.has(s), "That URL is reserved");

/** Suggest a slug from a workspace name (Latin only; Indic names fall back to "studio"). */
export function slugify(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s.length >= 3 ? s : `${s || "studio"}-${Math.random().toString(36).slice(2, 6)}`;
}
