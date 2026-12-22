"use client";

import { useState } from "react";
import { toast } from "sonner";
import { FileDown, ShieldOff } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { LOCALIZATION_TARGETS } from "@/lib/languages";
import { CONSENT_USES } from "@/lib/schemas/voice";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

type Consent = {
  record: {
    id: string;
    type: string;
    subject_name: string;
    subject_contact: string | null;
    scope: { languages?: string[]; projects?: "all" | string[]; uses?: string[]; territory?: string };
    signed_at: string;
    expires_at: string | null;
    revoked_at: string | null;
    document_asset_id: string | null;
  };
  voices: number;
};
type Voice = { id: string; display_name: string; language: string; active: boolean; consent_record_id: string | null };

const TYPES = [
  { value: "voice", label: "Voice" },
  { value: "likeness", label: "Likeness" },
  { value: "writer_ip", label: "Writer IP" },
  { value: "style_corpus", label: "Style corpus" },
];
const USE_LABELS: Record<string, string> = { clone_voice: "Clone voice", tts_in_series: "TTS in series", promo: "Promo" };
const LANGS = [...LOCALIZATION_TARGETS, "hinglish"];

async function upload<T>(url: string, meta: unknown, file: File | null): Promise<T> {
  const fd = new FormData();
  fd.set("meta", JSON.stringify(meta));
  if (file) fd.set("file", file);
  const res = await fetch(url, { method: "POST", body: fd });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  return body as T;
}

/** Consent register: create (with the signed document), revoke, templates; voice cloning when enabled. */
export function ConsentRegister({ slug, initial, series, voices, cloningEnabled }: { slug: string; initial: Consent[]; series: { id: string; title: string }[]; voices: Voice[]; cloningEnabled: boolean }) {
  const [rows, setRows] = useState(initial);
  const [type, setType] = useState("voice");
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [langs, setLangs] = useState<string[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [uses, setUses] = useState<string[]>(["tts_in_series"]);
  const [territory, setTerritory] = useState("India");
  const [signedAt, setSignedAt] = useState(new Date().toISOString().slice(0, 10));
  const [expiresAt, setExpiresAt] = useState("");
  const [doc, setDoc] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const base = `/api/w/${slug}/consents`;
  const reload = async () => setRows((await apiFetch<{ consents: Consent[] }>(base)).consents);
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  async function create() {
    setSaving(true);
    try {
      await upload(base, { type, subject_name: name, subject_contact: contact || null, scope: { languages: langs, projects: projects.length ? projects : "all", uses, territory }, signed_at: signedAt, expires_at: expiresAt || null }, doc);
      toast.success("Consent recorded");
      setName("");
      setContact("");
      setDoc(null);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  }

  async function revoke(id: string) {
    if (!window.confirm("Revoke this consent? Linked cloned voices are disabled and media that used them is flagged.")) return;
    try {
      const out = await apiFetch<{ voices_disabled: number; assets_flagged: number }>(`${base}/${id}/revoke`, { method: "POST" });
      toast.success(`Revoked. ${out.voices_disabled} voice(s) disabled, ${out.assets_flagged} file(s) flagged.`);
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't revoke");
    }
  }

  async function openDoc(assetId: string) {
    try {
      window.open((await apiFetch<{ url: string }>(`/api/w/${slug}/assets/${assetId}/download`)).url, "_blank");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't open");
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Consent register</h1>
        <p className="text-muted-foreground text-sm">
          Every cloned voice or likeness needs a signed consent on file (IT Amendment Rules 2026). Templates:{" "}
          <a className="underline" href="/templates/consent-en.pdf" download>
            English PDF
          </a>
          ,{" "}
          <a className="underline" href="/templates/consent-hi.pdf" download>
            हिन्दी PDF
          </a>
          .
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">New consent record</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-3 md:grid-cols-2">
            <select className="rounded border bg-transparent px-2 py-2" value={type} onChange={(e) => setType(e.target.value)}>
              {TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <Input placeholder="Subject name (person giving consent)" value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Contact (phone or email)" value={contact} onChange={(e) => setContact(e.target.value)} />
            <Input placeholder="Territory" value={territory} onChange={(e) => setTerritory(e.target.value)} />
            <label className="flex items-center gap-2">
              Signed on <Input type="date" value={signedAt} onChange={(e) => setSignedAt(e.target.value)} className="w-44" />
            </label>
            <label className="flex items-center gap-2">
              Expires <Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} className="w-44" />
            </label>
          </div>
          <div>
            <div className="mb-1 font-medium">Uses</div>
            <div className="flex flex-wrap gap-3">
              {CONSENT_USES.map((u) => (
                <label key={u} className="flex items-center gap-1">
                  <input type="checkbox" checked={uses.includes(u)} onChange={() => setUses(toggle(uses, u))} /> {USE_LABELS[u]}
                </label>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1 font-medium">Languages (none = all)</div>
            <div className="flex flex-wrap gap-2">
              {LANGS.map((l) => (
                <label key={l} className="flex items-center gap-1">
                  <input type="checkbox" checked={langs.includes(l)} onChange={() => setLangs(toggle(langs, l))} /> {LANGUAGE_LABELS[l] ?? l}
                </label>
              ))}
            </div>
          </div>
          {series.length > 0 && (
            <div>
              <div className="mb-1 font-medium">Series (none = all)</div>
              <div className="flex flex-wrap gap-2">
                {series.map((s) => (
                  <label key={s.id} className="flex items-center gap-1">
                    <input type="checkbox" checked={projects.includes(s.id)} onChange={() => setProjects(toggle(projects, s.id))} /> {s.title}
                  </label>
                ))}
              </div>
            </div>
          )}
          <label className="flex items-center gap-2">
            Signed document (PDF or image) <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setDoc(e.target.files?.[0] ?? null)} />
          </label>
          <Button disabled={saving || name.trim().length < 2} onClick={create}>
            Save consent
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Records</CardTitle>
        </CardHeader>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">No consent records yet.</p>
          ) : (
            <ul className="divide-y text-sm">
              {rows.map(({ record: r, voices: n }) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="font-medium">{r.subject_name}</span>
                  <Badge variant="secondary">{TYPES.find((t) => t.value === r.type)?.label ?? r.type}</Badge>
                  {r.revoked_at ? <Badge variant="destructive">revoked</Badge> : r.expires_at && new Date(r.expires_at) < new Date() ? <Badge variant="outline">expired</Badge> : null}
                  <span className="text-muted-foreground text-xs">
                    {(r.scope.uses ?? []).map((u) => USE_LABELS[u] ?? u).join(", ") || "—"} · {r.scope.languages?.length ? r.scope.languages.map((l) => LANGUAGE_LABELS[l] ?? l).join(", ") : "all languages"} · signed{" "}
                    {new Date(r.signed_at).toLocaleDateString("en-IN")}
                    {n ? ` · ${n} voice(s)` : ""}
                  </span>
                  <span className="ml-auto flex gap-1">
                    {r.document_asset_id && (
                      <Button size="sm" variant="ghost" onClick={() => openDoc(r.document_asset_id!)}>
                        <FileDown className="size-4" />
                      </Button>
                    )}
                    {!r.revoked_at && (
                      <Button size="sm" variant="ghost" onClick={() => revoke(r.id)}>
                        <ShieldOff className="mr-1 size-4" /> Revoke
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {cloningEnabled && <CloneVoiceCard slug={slug} consents={rows.filter((c) => c.record.type === "voice" && !c.record.revoked_at && c.record.scope.uses?.includes("clone_voice"))} series={series} voices={voices} />}
    </div>
  );
}

function CloneVoiceCard({ slug, consents, series, voices }: { slug: string; consents: Consent[]; series: { id: string; title: string }[]; voices: Voice[] }) {
  const [consentId, setConsentId] = useState(consents[0]?.record.id ?? "");
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("hi");
  const [seriesId, setSeriesId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [list, setList] = useState(voices);
  const [busy, setBusy] = useState(false);

  async function clone() {
    setBusy(true);
    try {
      await upload(`/api/w/${slug}/voices/clone`, { name, language, consent_record_id: consentId, series_id: seriesId || undefined, provider: "sarvam" }, file);
      toast.success("Voice cloned");
      setList((await apiFetch<{ voices: Voice[] }>(`/api/w/${slug}/voices/clone`)).voices);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Cloning failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Clone a voice</CardTitle>
        <CardDescription className="text-amber-700">Cloned voices can have accent and pronunciation issues in Indian languages; prefer library voices.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {consents.length === 0 ? (
          <p className="text-muted-foreground">Record a voice consent that includes &quot;Clone voice&quot; first.</p>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2">
              <select className="rounded border bg-transparent px-2 py-2" value={consentId} onChange={(e) => setConsentId(e.target.value)}>
                {consents.map((c) => (
                  <option key={c.record.id} value={c.record.id}>
                    Consent: {c.record.subject_name}
                  </option>
                ))}
              </select>
              <Input placeholder="Voice name" value={name} onChange={(e) => setName(e.target.value)} />
              <select className="rounded border bg-transparent px-2 py-2" value={language} onChange={(e) => setLanguage(e.target.value)}>
                {LANGS.map((l) => (
                  <option key={l} value={l}>
                    {LANGUAGE_LABELS[l] ?? l}
                  </option>
                ))}
              </select>
              <select className="rounded border bg-transparent px-2 py-2" value={seriesId} onChange={(e) => setSeriesId(e.target.value)}>
                <option value="">Any series in the consent</option>
                {series.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2">
              Reference audio (10–15 s, one speaker, WAV) <input type="file" accept="audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </label>
            <Button disabled={busy || !file || name.trim().length < 2} onClick={clone}>
              {busy ? "Cloning…" : "Clone voice"}
            </Button>
          </>
        )}
        {list.length > 0 && (
          <ul className="divide-y">
            {list.map((v) => (
              <li key={v.id} className="flex items-center gap-2 py-1">
                {v.display_name} <span className="text-muted-foreground text-xs">{LANGUAGE_LABELS[v.language] ?? v.language}</span>
                {!v.active && <Badge variant="destructive">disabled</Badge>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
