/** Job 'billing.invoice': GST tax invoice PDF (Playwright), stored privately and emailed. */
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { invoices, mediaAssets } from "@/db/schema";
import { formatInr } from "@/lib/billing/plans";
import { db as defaultDb, type DB } from "@/lib/server/db";
import { AppError } from "@/lib/server/errors";
import { logger } from "@/lib/server/logger";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "@/lib/server/storage";
import { chromiumPdf, type PdfRenderer } from "../exports/pdf";

export interface Seller {
  name: string;
  gstin: string;
  address: string;
  state: string;
}

const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
  );

export function invoiceHtml(inv: typeof invoices.$inferSelect, seller: Seller) {
  const c = inv.customer as {
    name?: string;
    gstin?: string | null;
    address?: string | null;
    state?: string | null;
  };
  const rows = inv.igst_paise
    ? `<tr><td>IGST @ 18%</td><td class="r">${formatInr(inv.igst_paise)}</td></tr>`
    : `<tr><td>CGST @ 9%</td><td class="r">${formatInr(inv.cgst_paise)}</td></tr><tr><td>SGST @ 9%</td><td class="r">${formatInr(inv.sgst_paise)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{font-family:"Noto Sans","Noto Sans Devanagari",sans-serif;font-size:10pt;margin:32px;color:#111}
h1{font-size:18pt;margin:0 0 4px}table{border-collapse:collapse;width:100%}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:left}
.r{text-align:right}.grid{display:flex;justify-content:space-between;gap:24px;margin:16px 0}.muted{color:#555}.total td{font-weight:700;border-top:2px solid #111}
</style></head><body>
<h1>Tax Invoice</h1>
<div class="muted">Invoice ${esc(inv.number)} · ${esc(inv.created_at.toISOString().slice(0, 10))}</div>
<div class="grid"><div><b>${esc(seller.name)}</b><br>${esc(seller.address)}<br>GSTIN ${esc(seller.gstin || "not set")}<br>State code ${esc(seller.state)}</div>
<div><b>Bill to</b><br>${esc(c.name)}<br>${esc(c.address ?? "")}<br>${c.gstin ? `GSTIN ${esc(c.gstin)}<br>` : ""}Place of supply: ${esc(inv.place_of_supply ?? "")}</div></div>
<table><thead><tr><th>Description (SAC 998431)</th><th class="r">Amount</th></tr></thead><tbody>
<tr><td>${esc(inv.description)}</td><td class="r">${formatInr(inv.taxable_paise)}</td></tr>
${rows}
<tr class="total"><td>Total (INR)</td><td class="r">${formatInr(inv.amount_paise)}</td></tr>
</tbody></table>
<p class="muted">Paid via Razorpay, payment ${esc(inv.razorpay_payment_id)}. This is a computer-generated invoice.</p>
</body></html>`;
}

export async function renderInvoice(
  invoiceId: string,
  deps: {
    database?: DB;
    storage?: ObjectStorage;
    pdf?: PdfRenderer;
    seller?: Seller;
    email?: (
      to: string,
      subject: string,
      text: string,
      pdf: Buffer,
      filename: string,
    ) => Promise<boolean>;
  } = {},
) {
  const database = deps.database ?? defaultDb();
  const [inv] = await database.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!inv) throw new AppError("NOT_FOUND", "Invoice not found");
  const seller = deps.seller ?? {
    name: process.env.BUSINESS_LEGAL_NAME ?? "Kissa Studio",
    gstin: process.env.BUSINESS_GSTIN ?? "",
    address: process.env.BUSINESS_ADDRESS ?? "",
    state: process.env.BUSINESS_STATE ?? "27",
  };
  const pdf = await (deps.pdf ?? chromiumPdf)(invoiceHtml(inv, seller));
  const id = randomUUID();
  const filename = `invoice_${(inv.number ?? inv.id).replace(/[^\w-]+/g, "_")}.pdf`;
  const key = assetKey(inv.workspace_id, "invoices", id, filename);
  await (deps.storage ?? defaultStorage()).put(key, pdf, "application/pdf");
  await database
    .insert(mediaAssets)
    .values({
      id,
      workspace_id: inv.workspace_id,
      kind: "pdf",
      storage_key: key,
      mime: "application/pdf",
      bytes: pdf.length,
      checksum_sha256: createHash("sha256").update(pdf).digest("hex"),
      metadata: { role: "invoice", invoice_id: inv.id, filename },
    });
  await database.update(invoices).set({ pdf_asset_id: id }).where(eq(invoices.id, inv.id));
  const to = (inv.customer as { email?: string | null }).email;
  if (to && !inv.emailed_at) {
    const sent = await (deps.email ?? resendWithAttachment)(
      to,
      `Invoice ${inv.number} from ${seller.name}`,
      `Thank you for your payment of ${formatInr(inv.amount_paise)}. Your tax invoice is attached.`,
      pdf,
      filename,
    );
    if (sent)
      await database
        .update(invoices)
        .set({ emailed_at: new Date() })
        .where(eq(invoices.id, inv.id));
  }
  return { pdf_asset_id: id };
}

async function resendWithAttachment(
  to: string,
  subject: string,
  text: string,
  pdf: Buffer,
  filename: string,
) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.INVITE_FROM_EMAIL ?? "Kissa Studio <billing@kissa.studio>",
      to: [to],
      subject,
      text,
      attachments: [{ filename, content: pdf.toString("base64") }],
    }),
  });
  if (!res.ok) logger.warn({ status: res.status }, "invoice email failed");
  return res.ok;
}
