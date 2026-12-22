import type { Metadata } from "next";
import { AppError } from "@/lib/app-error";
import { languageConfig } from "@/lib/languages";
import { reviewPack } from "@/lib/server/editor";
import { ReviewView } from "./review-view";

export const metadata: Metadata = { title: "Script review", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ReviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const pack = await reviewPack(token);
    return <ReviewView token={token} pack={JSON.parse(JSON.stringify(pack))} lang={languageConfig(pack.series.language).bcp47} />;
  } catch (e) {
    if (e instanceof AppError && e.code === "NOT_FOUND") {
      return (
        <main className="mx-auto max-w-lg p-10 text-center">
          <h1 className="text-xl font-semibold">{e.httpStatus === 410 ? "This review link has expired" : "Review link not found"}</h1>
          <p className="text-muted-foreground mt-2 text-sm">Ask the studio for a new link.</p>
        </main>
      );
    }
    throw e;
  }
}
