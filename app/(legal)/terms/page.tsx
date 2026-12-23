import type { Metadata } from "next";
import Link from "next/link";
import { legalContacts } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms of Service · Kissa Studio", robots: { index: false } };

export default function TermsPage() {
  const c = legalContacts();
  return (
    <>
      <h1>Terms of Service</h1>
      <p className="text-sm text-muted-foreground">Last updated {c.updated}. Provided by {c.company}, {c.address}.</p>

      <h2>1. The service</h2>
      <p>Kissa Studio is a writers&apos; room and localization tool for vertical micro-dramas. It helps you plan series, draft and score scripts, translate, dub and package episodes. AI features produce drafts that you review; you decide what to publish.</p>

      <h2>2. You own your inputs and outputs</h2>
      <ul>
        <li>Everything you upload (bibles, scripts, style samples, audio, video, voice recordings) stays yours.</li>
        <li>Everything the service generates for you (beat maps, scripts, translations, dubbed audio, exports) is yours, to the extent the law allows. We assign to you any rights we may have in those outputs.</li>
        <li>You give us only the limited permission we need to host, process and show your content to you and the people you invite, and to run the features you use.</li>
      </ul>

      <h2>3. No training without opt-in</h2>
      <p>We do not use your content to train or fine-tune any AI model, ours or a vendor&apos;s, unless a workspace owner turns on an explicit opt-in. We use AI vendors under terms that bar them from training on API data; see the <Link className="underline" href="/privacy">Privacy Policy</Link> for the list.</p>

      <h2>4. Acceptable use</h2>
      <p>You must not use Kissa Studio to:</p>
      <ul>
        <li>clone a voice or create a likeness of a real person without their recorded, informed consent (we require a consent record before any voice clone or lip-sync);</li>
        <li>create non-consensual intimate imagery, or any sexual content involving minors;</li>
        <li>create deepfakes intended to deceive, defame, harass or impersonate, or to interfere with elections;</li>
        <li>remove or hide the AI-generated label or metadata we attach to AI-voiced or AI-altered media;</li>
        <li>infringe anyone&apos;s copyright, or break Indian law, including the Information Technology Act, 2000 and the rules under it.</li>
      </ul>
      <p>We may suspend content or accounts that break these rules. Anyone can report content at <Link className="underline" href="/report">/report</Link>; we act on deepfake complaints within 2 hours.</p>

      <h2>5. AI output</h2>
      <p>AI output can be wrong, clichéd, or close to existing work. Review it before you publish, especially dialogue in South Indian languages, where we always offer a colloquial pass and recommend human review.</p>

      <h2>6. Plans, credits and payment</h2>
      <p>Prices are in Indian rupees and include GST where shown. Payments are processed by Razorpay. Included minutes expire at the end of each billing period; bought credit packs do not expire while your workspace is active. Subscriptions renew until cancelled; cancellation takes effect at the end of the paid period. Refunds follow the policy shown at checkout.</p>

      <h2>7. Your data when you leave</h2>
      <p>A workspace owner can export all data as a ZIP at any time and can delete the workspace. Deleted workspaces are hidden at once and permanently erased after 30 days.</p>

      <h2>8. Liability</h2>
      <p>To the extent the law allows, our total liability for any claim is limited to the fees you paid in the 12 months before the claim. We are not liable for indirect or consequential loss.</p>

      <h2>9. Law and disputes</h2>
      <p>These terms are governed by the laws of India. Courts at [city] have exclusive jurisdiction.</p>

      <h2>10. Contact</h2>
      <p>Grievance Officer: {c.grievanceName}, <a className="underline" href={`mailto:${c.grievanceEmail}`}>{c.grievanceEmail}</a>.</p>
    </>
  );
}
