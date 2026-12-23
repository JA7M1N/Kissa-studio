import Link from "next/link";

/** Legal pages: static, English, with a draft banner until counsel signs off. */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-4 px-4 text-sm">
          <Link href="/" className="font-bold tracking-tight">Kissa Studio</Link>
          <nav aria-label="Legal" className="flex gap-3">
            <Link href="/terms" className="hover:underline">Terms</Link>
            <Link href="/privacy" className="hover:underline">Privacy</Link>
            <Link href="/ai-disclosure" className="hover:underline">AI disclosure</Link>
            <Link href="/report" className="hover:underline">Report content</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10">
        <p role="note" className="mb-8 rounded-md border border-amber-400 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
          DRAFT FOR LEGAL REVIEW. This text has not been approved by counsel and is not yet in force.
        </p>
        <article className="space-y-4 text-[15px] leading-7 [&_h1]:text-3xl [&_h1]:font-semibold [&_h2]:mt-8 [&_h2]:text-xl [&_h2]:font-semibold [&_li]:ml-5 [&_li]:list-disc">
          {children}
        </article>
      </main>
    </div>
  );
}
