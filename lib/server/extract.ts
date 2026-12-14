import "server-only";
import { fountainToText } from "@/lib/style/chunker";
import type { StyleExt } from "@/lib/schemas/style";
import { nfc } from "@/lib/text";

/** Extract plain text from an uploaded script. Always NFC; ZWJ/ZWNJ are preserved. */
export async function extractText(ext: StyleExt, bytes: Buffer): Promise<string> {
  switch (ext) {
    case "txt":
      return nfc(decodeUtf8(bytes));
    case "fountain":
      return fountainToText(decodeUtf8(bytes));
    case "docx": {
      const mammoth = await import("mammoth");
      const { value } = await mammoth.extractRawText({ buffer: bytes });
      return nfc(value);
    }
    case "pdf": {
      const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
      const doc = await getDocumentProxy(new Uint8Array(bytes));
      const { text } = await pdfText(doc, { mergePages: false });
      return nfc((text as string[]).join("\n\n"));
    }
  }
}

function decodeUtf8(b: Buffer): string {
  const s = new TextDecoder("utf-8").decode(b);
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}
