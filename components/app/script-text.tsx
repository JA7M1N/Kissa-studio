import { languageConfig } from "@/lib/languages";
import { detectScript } from "@/lib/text";
import { cn } from "@/lib/utils";

/**
 * Renders user/LLM text with the right lang attribute and Noto font for its script, so
 * browsers shape Indic conjuncts correctly. `language` is a series language code.
 */
export function ScriptText({ text, language, as: Tag = "span", className }: { text: string; language?: string; as?: "span" | "div" | "p"; className?: string }) {
  const script = detectScript(text, 0.6);
  const lang = language ? languageConfig(language).bcp47 : undefined;
  return (
    <Tag lang={lang} className={cn(script === "Latn" || script === "Mixed" ? "script-text" : `script-${script}`, className)}>
      {text}
    </Tag>
  );
}
