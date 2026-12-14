import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-6 p-8 text-center">
      <p className="text-sm font-medium uppercase tracking-widest text-muted-foreground">Kissa Studio</p>
      <h1 className="text-4xl font-semibold tracking-tight">
        The writers&apos; room for Indian micro-drama
      </h1>
      <p className="text-muted-foreground">
        From series bible to 60–100 hook-and-cliffhanger episodes in Hindi, Hinglish and regional
        languages, then subtitles and dubs that ship with labels and consent records.
      </p>
      <div className="flex gap-3">
        <Button asChild>
          <Link href="/login">Sign in</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/api/health">System status</Link>
        </Button>
      </div>
    </main>
  );
}
