"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { canAssignRole, ROLE_LABELS, ROLES, type Role } from "@/lib/authz";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type MemberRow = { id: string; user_id: string; role: Role; label: string };
type InviteRow = { id: string; email: string; role: Role; expires_at: string };

async function api(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? "Request failed");
  return body;
}

export function MembersManager(props: {
  slug: string;
  actorRole: Role;
  actorUserId: string;
  members: MemberRow[];
  invites: InviteRow[];
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("writer");
  const [link, setLink] = useState<string | null>(null);
  const assignable = ROLES.filter((r) => canAssignRole(props.actorRole, r));
  const base = `/api/w/${props.slug}`;

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast.success(ok);
      router.refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    await run(async () => {
      const res = await api(`${base}/invites`, { method: "POST", body: JSON.stringify({ email, role }) });
      setLink(res.emailed ? null : res.link);
      setEmail("");
    }, "Invite created");
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Members</h1>
      <Card>
        <CardHeader><CardTitle>Invite someone</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <form onSubmit={invite} className="flex flex-wrap gap-2">
            <Input type="email" placeholder="name@studio.in" value={email} onChange={(e) => setEmail(e.target.value)}
              required className="max-w-xs" />
            <Select value={role} onValueChange={(v) => setRole(v as Role)}>
              <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
              <SelectContent>
                {assignable.map((r) => <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button type="submit">Invite</Button>
          </form>
          {link && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Email isn&apos;t set up. Share this link:</span>
              <Input readOnly value={link} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
              <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(link).then(() => toast.success("Copied"))}>
                Copy
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Table>
        <TableHeader>
          <TableRow><TableHead>Member</TableHead><TableHead>Role</TableHead><TableHead /></TableRow>
        </TableHeader>
        <TableBody>
          {props.members.map((m) => {
            const editable = !(m.role === "owner" && props.actorRole !== "owner");
            return (
              <TableRow key={m.id}>
                <TableCell>
                  {m.label} {m.user_id === props.actorUserId && <Badge variant="outline">you</Badge>}
                </TableCell>
                <TableCell>
                  {editable ? (
                    <Select value={m.role}
                      onValueChange={(v) => run(() => api(`${base}/members/${m.id}`, { method: "PATCH", body: JSON.stringify({ role: v }) }), "Role updated")}>
                      <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(assignable.includes(m.role) ? assignable : [m.role, ...assignable]).map((r) => (
                          <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge>{ROLE_LABELS[m.role]}</Badge>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {m.role !== "owner" && (
                    <Button size="sm" variant="ghost"
                      onClick={() => run(() => api(`${base}/members/${m.id}`, { method: "DELETE" }), "Member removed")}>
                      Remove
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      {props.invites.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Pending invites</CardTitle></CardHeader>
          <CardContent>
            <ul className="space-y-2 text-sm">
              {props.invites.map((i) => (
                <li key={i.id} className="flex items-center justify-between">
                  <span>{i.email} · {ROLE_LABELS[i.role]} · expires {new Date(i.expires_at).toLocaleDateString("en-IN")}</span>
                  <Button size="sm" variant="ghost"
                    onClick={() => run(() => api(`${base}/invites/${i.id}`, { method: "DELETE" }), "Invite revoked")}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
