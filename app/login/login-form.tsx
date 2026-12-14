"use client";

import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { safeNext } from "@/lib/safe-redirect";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Normalise an Indian mobile number to E.164 (+91XXXXXXXXXX). Other +country numbers pass through. */
function toE164(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  if (/^\+\d{8,15}$/.test(digits)) return digits;
  const d = digits.replace(/^0+/, "");
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^91[6-9]\d{9}$/.test(d)) return `+${d}`;
  return null;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const supabase = supabaseBrowser();
  const callback = () =>
    `${window.location.origin}/auth/callback?next=${encodeURIComponent(next)}`;

  const [email, setEmail] = useState("");
  const [emailSent, setEmailSent] = useState(false);
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function sendMagicLink(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: callback() },
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    setEmailSent(true);
  }

  async function google() {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: callback() },
    });
    if (error) toast.error(error.message);
  }

  async function sendOtp(e: React.FormEvent) {
    e.preventDefault();
    const e164 = toE164(phone);
    if (!e164) return toast.error("Enter a 10-digit Indian mobile number or +country code");
    setBusy(true);
    const { error } = await supabase.auth.signInWithOtp({ phone: e164 });
    setBusy(false);
    if (error) return toast.error(error.message);
    setPhone(e164);
    setOtpSent(true);
  }

  async function verifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.verifyOtp({ phone, token: otp.trim(), type: "sms" });
    setBusy(false);
    if (error) return toast.error(error.message);
    router.replace(next);
    router.refresh();
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle>Sign in to Kissa Studio</CardTitle>
        <CardDescription>Use your phone, email or Google account.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs defaultValue="phone">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="phone">Phone</TabsTrigger>
            <TabsTrigger value="email">Email</TabsTrigger>
          </TabsList>
          <TabsContent value="phone" className="pt-2">
            {!otpSent ? (
              <form onSubmit={sendOtp} className="space-y-3">
                <Label htmlFor="phone">Mobile number</Label>
                <Input id="phone" inputMode="tel" placeholder="98765 43210" value={phone}
                  onChange={(e) => setPhone(e.target.value)} required />
                <Button type="submit" className="w-full" disabled={busy}>Send OTP</Button>
              </form>
            ) : (
              <form onSubmit={verifyOtp} className="space-y-3">
                <Label htmlFor="otp">Enter the 6-digit code sent to {phone}</Label>
                <Input id="otp" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                  value={otp} onChange={(e) => setOtp(e.target.value)} required />
                <Button type="submit" className="w-full" disabled={busy}>Verify and sign in</Button>
                <Button type="button" variant="link" className="w-full" onClick={() => setOtpSent(false)}>
                  Use a different number
                </Button>
              </form>
            )}
          </TabsContent>
          <TabsContent value="email" className="pt-2">
            {emailSent ? (
              <p className="text-sm text-muted-foreground">
                Check {email} for a sign-in link. You can close this tab.
              </p>
            ) : (
              <form onSubmit={sendMagicLink} className="space-y-3">
                <Label htmlFor="email">Work email</Label>
                <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                <Button type="submit" className="w-full" disabled={busy}>Email me a sign-in link</Button>
              </form>
            )}
          </TabsContent>
        </Tabs>
        <div className="relative text-center text-xs text-muted-foreground">
          <span className="bg-card px-2">or</span>
        </div>
        <Button variant="outline" className="w-full" onClick={google}>Continue with Google</Button>
      </CardContent>
    </Card>
  );
}
