"use client";

import { useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import { formatInr, formatMinutes, type Entitlements } from "@/lib/billing/plans";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Overview = {
  workspace: {
    plan: string;
    trial_ends_at: string | null;
    gstin: string | null;
    billing: { name?: string; address?: string; state?: string; email?: string };
  };
  entitlements: Entitlements;
  subscription: {
    plan_code: string;
    seats: number;
    status: string;
    current_period_end: string | null;
    cancel_at_period_end: boolean;
    interval: string;
  } | null;
  seats_used: number;
  balance: { ledger_ms: number; held_ms: number; available_ms: number };
  ledger: {
    id: string;
    created_at: string;
    delta_ms: number;
    reason: string;
    note: string | null;
    balance_after_ms: number;
    expires_at: string | null;
  }[];
  usage: { day: string; ms: number }[];
  invoices: {
    id: string;
    number: string | null;
    created_at: string;
    amount_paise: number;
    gst_paise: number;
    description: string | null;
    pdf_asset_id: string | null;
  }[];
  plans: {
    code: string;
    name: string;
    per_seat: boolean;
    min_seats: number;
    included_minutes: number;
    price_paise: number;
    yearly_price_paise?: number;
    monthly: { net_paise: number; gross_paise: number };
  }[];
  packs: {
    code: string;
    minutes: number;
    discount_bp: number;
    net_paise: number;
    gross_paise: number;
  }[];
};

declare global {
  interface Window {
    Razorpay?: new (opts: Record<string, unknown>) => {
      open(): void;
      on(ev: string, cb: (r: unknown) => void): void;
    };
  }
}

function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load Razorpay Checkout"));
    document.body.appendChild(s);
  });
}

const date = (s: string | null) =>
  s
    ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";

export function BillingPanel({
  slug,
  keyId,
  initial,
}: {
  slug: string;
  keyId: string;
  initial: Overview;
}) {
  const [o, setO] = useState(initial);
  const [seats, setSeats] = useState(
    Math.max(3, initial.subscription?.seats ?? initial.seats_used),
  );
  const [busy, setBusy] = useState(false);
  const base = `/api/w/${slug}/billing`;
  const reload = async () => setO(await apiFetch<Overview>(base));

  async function checkout(opts: Record<string, unknown>) {
    await loadCheckout();
    await new Promise<void>((resolve) => {
      const rz = new window.Razorpay!({
        key: keyId,
        name: "Kissa Studio",
        theme: { color: "#111111" },
        ...opts,
        handler: async (resp: Record<string, string>) => {
          try {
            await apiFetch(`${base}/verify`, { method: "POST", body: JSON.stringify(resp) });
            toast.success("Payment received. It can take a minute to show here.");
          } catch (e) {
            toast.error((e as Error).message);
          }
          resolve();
        },
        modal: { ondismiss: () => resolve() },
      });
      rz.on("payment.failed", () => toast.error("Payment failed. You weren't charged."));
      rz.open();
    });
    setTimeout(() => void reload(), 4000);
  }

  async function subscribe(plan: string, interval: "monthly" | "yearly" = "monthly") {
    setBusy(true);
    try {
      const r = await apiFetch<{ subscription_id: string }>(`${base}/subscribe`, {
        method: "POST",
        body: JSON.stringify({ plan, seats, interval }),
      });
      await checkout({ subscription_id: r.subscription_id, description: `${plan} plan` });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function buy(code: string) {
    setBusy(true);
    try {
      const r = await apiFetch<{ order_id: string; amount: number }>(`${base}/packs`, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      await checkout({
        order_id: r.order_id,
        amount: r.amount,
        currency: "INR",
        description: "Localization credits",
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function post(path: string, body: unknown, ok: string) {
    try {
      await apiFetch(`${base}/${path}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(ok);
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function saveDetails(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await apiFetch(base, {
        method: "PATCH",
        body: JSON.stringify(Object.fromEntries(f.entries())),
      });
      toast.success("Billing details saved");
      await reload();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  const e = o.entitlements;
  const maxDay = Math.max(1, ...o.usage.map((u) => u.ms));
  const sub = o.subscription;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Billing</h1>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground">Plan</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="text-xl font-semibold">
              {e.trial
                ? "Trial (Studio features)"
                : (o.plans.find((p) => p.code === e.plan)?.name ?? "Free")}
            </div>
            {e.trial && <p className="text-sm text-muted-foreground">Ends {date(e.trialEndsAt)}</p>}
            {sub && (
              <p className="text-sm text-muted-foreground">
                {sub.status}
                {sub.current_period_end &&
                  `, ${sub.cancel_at_period_end ? "ends" : "renews"} ${date(sub.current_period_end)}`}
              </p>
            )}
            <p className="text-sm">
              Seats: {o.seats_used} used{e.maxSeats ? ` of ${e.maxSeats}` : ""}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground">Localization credits</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            <div className="text-xl font-semibold">
              {formatMinutes(Math.max(0, o.balance.available_ms))}
            </div>
            {o.balance.held_ms > 0 && (
              <p className="text-sm text-muted-foreground">
                {formatMinutes(o.balance.held_ms)} held by running jobs
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              1 credit-minute = 1 minute of AI dubbing in one language. Subtitles cost a third,
              lip-sync about 6.7×.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm text-muted-foreground">Usage, last 30 days</CardTitle>
          </CardHeader>
          <CardContent>
            {o.usage.length ? (
              <div
                className="flex h-20 items-end gap-0.5"
                role="img"
                aria-label="Daily credit usage"
              >
                {o.usage.map((u) => (
                  <div
                    key={u.day}
                    title={`${u.day}: ${formatMinutes(u.ms)}`}
                    className="flex-1 rounded-t bg-primary/70"
                    style={{ height: `${Math.max(4, (u.ms / maxDay) * 100)}%` }}
                  />
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No usage yet.</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {sub?.status === "active" ? "Your subscription" : "Choose a plan"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground">
            Prices exclude 18% GST. Pay by UPI, card or netbanking.
          </p>
          <div className="flex items-center gap-2 text-sm">
            Seats for Studio
            <Input
              type="number"
              min={3}
              className="w-20"
              value={seats}
              onChange={(ev) => setSeats(Number(ev.target.value))}
            />
          </div>
          <div className="grid gap-3 md:grid-cols-4">
            {o.plans.map((p) => (
              <div key={p.code} className="rounded-md border p-3 text-sm">
                <div className="font-medium">{p.name}</div>
                <div className="text-lg font-semibold">
                  {formatInr(p.price_paise)}
                  <span className="text-xs font-normal text-muted-foreground">
                    {p.per_seat ? " / seat / month" : " / month"}
                  </span>
                </div>
                {p.yearly_price_paise && (
                  <div className="text-xs text-muted-foreground">
                    or {formatInr(p.yearly_price_paise)} / year
                  </div>
                )}
                {p.included_minutes > 0 && (
                  <div className="text-xs">{p.included_minutes} localization minutes / month</div>
                )}
                {sub?.status === "active" && sub.plan_code === p.code ? (
                  <Badge className="mt-2">Current</Badge>
                ) : (
                  <div className="mt-2 flex gap-1">
                    <Button size="sm" disabled={busy} onClick={() => subscribe(p.code)}>
                      Choose
                    </Button>
                    {p.yearly_price_paise && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => subscribe(p.code, "yearly")}
                      >
                        Yearly
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
          {sub?.status === "active" && (
            <div className="flex flex-wrap gap-2">
              {o.plans.find((p) => p.code === sub.plan_code)?.per_seat && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => post("seats", { seats }, "Seats updated")}
                >
                  Set seats to {seats}
                </Button>
              )}
              {!sub.cancel_at_period_end && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    confirm("Cancel at the end of this billing period?") &&
                    void post("cancel", {}, "Your plan ends at the end of this period")
                  }
                >
                  Cancel subscription
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Buy credits</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          {o.packs.map((p) => (
            <div key={p.code} className="rounded-md border p-3 text-sm">
              <div className="font-medium">{p.minutes.toLocaleString("en-IN")} minutes</div>
              <div className="text-lg font-semibold">{formatInr(p.net_paise)}</div>
              <div className="text-xs text-muted-foreground">
                {p.discount_bp / 100}% off, {formatInr(p.gross_paise)} incl. GST
              </div>
              <Button size="sm" className="mt-2" disabled={busy} onClick={() => buy(p.code)}>
                Buy
              </Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoice details</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveDetails} className="grid gap-2 text-sm md:grid-cols-2">
            <Input
              name="name"
              placeholder="Legal name"
              defaultValue={o.workspace.billing.name}
              required
            />
            <Input
              name="gstin"
              placeholder="GSTIN (optional)"
              defaultValue={o.workspace.gstin ?? ""}
            />
            <Input
              name="address"
              placeholder="Address"
              defaultValue={o.workspace.billing.address}
            />
            <Input
              name="state"
              placeholder="State code, e.g. 27"
              defaultValue={o.workspace.billing.state}
              required
              pattern="\d{2}"
            />
            <Input
              name="email"
              type="email"
              placeholder="Invoice email"
              defaultValue={o.workspace.billing.email}
            />
            <Button type="submit" size="sm" className="w-fit">
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoices</CardTitle>
        </CardHeader>
        <CardContent>
          {o.invoices.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Number</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {o.invoices.map((i) => (
                  <TableRow key={i.id}>
                    <TableCell className="font-mono text-xs">{i.number}</TableCell>
                    <TableCell>{date(i.created_at)}</TableCell>
                    <TableCell>{i.description}</TableCell>
                    <TableCell className="text-right">{formatInr(i.amount_paise)}</TableCell>
                    <TableCell>
                      {i.pdf_asset_id ? (
                        <a
                          className="underline"
                          href={`/api/w/${slug}/assets/${i.pdf_asset_id}/download`}
                        >
                          PDF
                        </a>
                      ) : (
                        <span className="text-xs text-muted-foreground">preparing</span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No invoices yet.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Credit ledger</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>What</TableHead>
                <TableHead className="text-right">Change</TableHead>
                <TableHead className="text-right">Balance</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {o.ledger.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>{date(l.created_at)}</TableCell>
                  <TableCell>
                    {l.note ?? l.reason}
                    {l.expires_at && (
                      <span className="text-xs text-muted-foreground">
                        {" "}
                        (expires {date(l.expires_at)})
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {l.delta_ms > 0 ? "+" : ""}
                    {formatMinutes(l.delta_ms)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatMinutes(l.balance_after_ms)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
