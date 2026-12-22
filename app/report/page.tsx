import { ReportForm } from "./report-form";

export const metadata = { title: "Report content · Kissa Studio" };

/** Public takedown page (no login). India IT Amendment Rules 2026: 2-hour response for deepfakes. */
export default function ReportPage() {
  return (
    <main className="mx-auto max-w-xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Report AI-generated content</h1>
      <p className="text-sm text-muted-foreground">
        Use this form if a video or audio made with Kissa Studio uses your face or voice without
        consent, impersonates someone, or infringes your rights. We act on non-consensual deepfake
        reports within 2 hours.
      </p>
      <ReportForm />
    </main>
  );
}
