import type { Metadata } from "next";
import Link from "next/link";
import { legalContacts } from "@/lib/legal";

export const metadata: Metadata = { title: "Privacy Policy · Kissa Studio", robots: { index: false } };

export default function PrivacyPage() {
  const c = legalContacts();
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="text-sm text-muted-foreground">Last updated {c.updated}. Data Fiduciary: {c.company}, {c.address}.</p>
      <p>This policy explains how we handle personal data under the Digital Personal Data Protection Act, 2023 (DPDP Act) and the rules made under it.</p>

      <h2>What we collect and why</h2>
      <ul>
        <li><strong>Account data</strong> (name, email or phone, workspace membership): to sign you in and run your workspace.</li>
        <li><strong>Content you upload or generate</strong> (scripts, bibles, style samples, audio, video): only to provide the features you use. It is your content; see our Terms.</li>
        <li><strong>Voice and likeness data</strong> (voice samples, consent recordings, actor details): only to create voices and lip-syncs the person has consented to. Consent records are kept as proof for as long as the voice is used, plus the retention period below.</li>
        <li><strong>Billing data</strong> (GSTIN, billing address, payment status): to invoice and meet tax law. Card and UPI details are handled by Razorpay; we never see them.</li>
        <li><strong>Usage data</strong> (pages used, feature events, errors): to keep the service working and improve it. Event data never includes your script text.</li>
        <li><strong>Public tools</strong> (Hook Checker, takedown reports): the text you paste into the Hook Checker is deleted after 24 hours; we keep only a hashed IP for abuse limits.</li>
      </ul>

      <h2>Consent and your rights</h2>
      <p>Where we rely on consent, you can withdraw it at any time; withdrawal does not affect processing already done. You have the right to access a summary of your personal data, to correct or complete it, to erase it, to nominate another person to exercise your rights, and to grievance redressal. Email <a className="underline" href={`mailto:${c.privacyEmail}`}>{c.privacyEmail}</a>.</p>

      <h2>Data deletion requests</h2>
      <p>Workspace owners can export and delete their workspace from Settings → Your data. Deleted workspaces are erased, including stored files, 30 days later. Any person can ask us to delete their personal data by email; we confirm within 7 days and complete within 30 days, unless the law requires us to keep it (for example, invoices, which we keep for 8 years).</p>

      <h2>Retention</h2>
      <ul>
        <li>Workspace content: until you delete it or the workspace, then 30 days.</li>
        <li>Backups: up to 30 days on a rolling basis.</li>
        <li>Invoices and payment records: 8 years (company and GST record-keeping law).</li>
        <li>Audit and takedown records: 3 years, for legal defence and IT Rules compliance.</li>
        <li>Hook Checker text: 24 hours.</li>
      </ul>

      <h2>No training on your data</h2>
      <p>We do not train AI models on your content without explicit opt-in. Our AI vendors are contracted not to train on API data and to keep it only for short abuse-monitoring periods where they offer that.</p>

      <h2>Where data is stored and who processes it</h2>
      <p>Our database runs in Mumbai, India. Some processors (AI and email vendors) may process data outside India, as the DPDP Act allows unless the Government restricts a country. The full list of processors, what we send them and where, is in our subprocessor list (docs/subprocessors.md, available on request).</p>

      <h2>Security</h2>
      <p>Data is encrypted in transit and at rest. Files are in private storage and shared only through links that expire within one hour. Access is limited by role, and every change is logged. We will notify you and the Data Protection Board of India of a personal data breach as the law requires.</p>

      <h2>Children</h2>
      <p>The service is for businesses and adults. We do not knowingly process children&apos;s data.</p>

      <h2>Grievance Officer</h2>
      <p>{c.grievanceName}, <a className="underline" href={`mailto:${c.grievanceEmail}`}>{c.grievanceEmail}</a>, {c.address}. We acknowledge complaints within 24 hours and resolve them within 15 days. For deepfake or impersonation complaints use <Link className="underline" href="/report">/report</Link>; we act within 2 hours. If you are not satisfied, you may complain to the Data Protection Board of India.</p>
    </>
  );
}
