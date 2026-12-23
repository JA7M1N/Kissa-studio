import type { Metadata } from "next";
import Link from "next/link";
import { legalContacts } from "@/lib/legal";

export const metadata: Metadata = { title: "AI disclosure · Kissa Studio", robots: { index: false } };

export default function AiDisclosurePage() {
  const c = legalContacts();
  return (
    <>
      <h1>How we label AI-generated media</h1>
      <p className="text-sm text-muted-foreground">Last updated {c.updated}.</p>
      <p>Kissa Studio uses AI to draft scripts, translate dialogue, generate voices and adjust lip movement. India&apos;s IT Rules, as amended in 2026, require AI-generated or AI-altered media to be clearly labelled. This page explains what we do.</p>

      <h2>Visible labels</h2>
      <ul>
        <li>Every dubbed or lip-synced video we export carries an on-screen label (for example &ldquo;AI-voiced&rdquo; or &ldquo;AI-altered&rdquo;). By default it stays on screen for the whole episode.</li>
        <li>A platform profile can change the label&apos;s wording, position or duration to match a platform&apos;s own rules, but it can&apos;t remove it. Removing it afterwards breaks our Terms.</li>
        <li>Scripts and translations that only help a human writer are not labelled, because they are not media shown to viewers. Writers can see which lines were AI-drafted inside the editor.</li>
      </ul>

      <h2>Persistent metadata</h2>
      <ul>
        <li>Exported media files carry embedded metadata stating that AI was used, which tools were used, and the workspace that made them.</li>
        <li>Every delivery package includes a compliance manifest (JSON) listing each AI step, the vendor, the date, and the consent record behind any cloned voice or likeness.</li>
      </ul>

      <h2>Consent for voices and likeness</h2>
      <p>We will not clone a voice or alter a face without a consent record from the person, captured in the app with their recorded agreement. Consent can be revoked; after that the voice can&apos;t be used for new work.</p>

      <h2>Complaints and takedowns</h2>
      <p>If you believe media made with Kissa Studio uses your voice or likeness without consent, report it at <Link className="underline" href="/report">/report</Link>. We disable the content within 2 hours of a valid complaint and keep a record of what we did.</p>
    </>
  );
}
