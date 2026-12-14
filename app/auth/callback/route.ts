import { NextResponse } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { supabaseServer } from "@/lib/server/supabase";
import { safeNext } from "@/lib/safe-redirect";

/** OAuth (PKCE code) and magic-link (token_hash) landing route. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get("next"));
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const supabase = await supabaseServer();

  let error: { message: string } | null = null;
  if (code) ({ error } = await supabase.auth.exchangeCodeForSession(code));
  else if (tokenHash && type) ({ error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type }));
  else error = { message: "Missing sign-in code" };

  if (error) {
    const to = new URL("/login", url.origin);
    to.searchParams.set("error", error.message);
    return NextResponse.redirect(to);
  }
  return NextResponse.redirect(new URL(next, url.origin));
}
