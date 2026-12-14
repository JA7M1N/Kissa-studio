"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { slugify } from "@/lib/slug";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const LANGUAGES = [
  ["hi", "Hindi (Devanagari)"],
  ["hinglish", "Hinglish"],
  ["en-IN", "English (India)"],
  ["ta", "Tamil"],
  ["te", "Telugu"],
  ["kn", "Kannada"],
  ["bn", "Bengali"],
  ["mr", "Marathi"],
] as const;
const STUDIO_TYPES = [
  ["production_house", "Production house"],
  ["regional_studio", "Regional studio"],
  ["agency", "Branded-content agency"],
  ["freelance_writer", "Freelance writer"],
] as const;

export function CreateWorkspaceForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [language, setLanguage] = useState("hi");
  const [studioType, setStudioType] = useState("production_house");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await fetch("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, slug, primary_language: language, studio_type: studioType }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body?.error?.message ?? "Could not create the workspace");
    router.replace(`/w/${body.workspace.slug}`);
    router.refresh();
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>Create your workspace</CardTitle>
        <CardDescription>A workspace holds your series, team and billing.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="name">Studio name</Label>
            <Input id="name" value={name} required onChange={(e) => {
              setName(e.target.value);
              if (!slugTouched) setSlug(slugify(e.target.value));
            }} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="slug">Workspace URL</Label>
            <div className="flex items-center gap-1 text-sm text-muted-foreground">
              <span>/w/</span>
              <Input id="slug" value={slug} required pattern="[a-z0-9]+(-[a-z0-9]+)*" minLength={3} maxLength={40}
                onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Primary language</Label>
            <Select value={language} onValueChange={setLanguage}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{LANGUAGES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Studio type</Label>
            <Select value={studioType} onValueChange={setStudioType}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{STUDIO_TYPES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button type="submit" className="w-full" disabled={busy}>Create workspace</Button>
        </form>
      </CardContent>
    </Card>
  );
}
