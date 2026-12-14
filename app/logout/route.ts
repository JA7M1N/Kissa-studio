import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/server/supabase";

async function signOut(req: Request) {
  const supabase = await supabaseServer();
  await supabase.auth.signOut();
  return NextResponse.redirect(new URL("/login", req.url), { status: 303 });
}

export const POST = signOut;
export const GET = signOut;
