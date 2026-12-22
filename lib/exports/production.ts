/** Production-planning views (scenes, locations, actors, props). Pure, client-safe. */
import type { Block } from "../schemas/script";
import { ACTION_BLOCK_MS, ONSCREEN_BLOCK_MS } from "../script/length";
import type { ExportEpisode } from "./types";

export interface Scene {
  episode: number;
  scene_no: number;
  heading: string;
  location: string;
  time: string | null;
  interior: "INT" | "EXT" | "INT/EXT" | null;
  characters: string[];
  lines: number;
  est_ms: number;
  block_ids: string[];
}

/** "INT. HAVELI COURTYARD - NIGHT" -> { location: "HAVELI COURTYARD", time: "NIGHT", interior: "INT" } */
export function parseHeading(heading: string) {
  let h = heading.trim();
  let interior: Scene["interior"] = null;
  const m = h.match(/^(INT\.?\/EXT|I\/E|INT|EXT)[.\s]+/i);
  if (m) {
    const k = m[1].toUpperCase();
    interior = k === "INT" ? "INT" : k === "EXT" ? "EXT" : "INT/EXT";
    h = h.slice(m[0].length);
  }
  const dash = h.split(/\s+[-–—]\s+/);
  const time = dash.length > 1 ? dash.pop()!.trim().toUpperCase() : null;
  const location = dash.join(" - ").trim().toUpperCase() || "UNSPECIFIED";
  return { location, time, interior };
}

function blockMs(b: Block): number {
  if (b.type === "dialogue") return b.est_ms ?? 0;
  if (b.type === "action") return ACTION_BLOCK_MS;
  if (b.type === "onscreen_text") return ONSCREEN_BLOCK_MS;
  return 0;
}

export function scenesOf(ep: Pick<ExportEpisode, "number" | "blocks">): Scene[] {
  const out: Scene[] = [];
  let cur: Scene | null = null;
  const start = (heading: string) => {
    const p = parseHeading(heading);
    cur = { episode: ep.number, scene_no: out.length + 1, heading, ...p, characters: [], lines: 0, est_ms: 0, block_ids: [] };
    out.push(cur);
    return cur;
  };
  for (const b of ep.blocks) {
    if (b.type === "scene") {
      start(b.text);
      cur!.block_ids.push(b.id);
      continue;
    }
    const s: Scene = cur ?? start("UNSPECIFIED");
    s.block_ids.push(b.id);
    s.est_ms += blockMs(b);
    if (b.type === "dialogue") {
      s.lines++;
      if (!s.characters.includes(b.character)) s.characters.push(b.character);
    }
  }
  return out;
}

export function byLocation(episodes: Pick<ExportEpisode, "number" | "blocks">[]) {
  const map = new Map<string, { location: string; scenes: Scene[]; est_ms: number }>();
  for (const ep of episodes)
    for (const sc of scenesOf(ep)) {
      const g = map.get(sc.location) ?? { location: sc.location, scenes: [], est_ms: 0 };
      g.scenes.push(sc);
      g.est_ms += sc.est_ms;
      map.set(sc.location, g);
    }
  return [...map.values()].sort((a, b) => b.est_ms - a.est_ms || a.location.localeCompare(b.location));
}

export function byActor(episodes: Pick<ExportEpisode, "number" | "blocks">[]) {
  const map = new Map<string, { character: string; episodes: Set<number>; scenes: Set<string>; lines: number; est_ms: number }>();
  for (const ep of episodes) {
    for (const sc of scenesOf(ep)) {
      for (const id of sc.block_ids) {
        const b = ep.blocks.find((x) => x.id === id);
        if (b?.type !== "dialogue") continue;
        const g = map.get(b.character) ?? { character: b.character, episodes: new Set(), scenes: new Set(), lines: 0, est_ms: 0 };
        g.episodes.add(ep.number);
        g.scenes.add(`${ep.number}.${sc.scene_no}`);
        g.lines++;
        g.est_ms += b.est_ms ?? 0;
        map.set(b.character, g);
      }
    }
  }
  return [...map.values()].sort((a, b) => b.lines - a.lines);
}

/** Props and wardrobe from shot lists: item -> episodes it appears in. */
export function propsAndWardrobe(episodes: Pick<ExportEpisode, "number" | "shots">[]) {
  const agg = (kind: "props" | "wardrobe") => {
    const m = new Map<string, Set<number>>();
    for (const ep of episodes) for (const sh of ep.shots ?? []) for (const item of sh[kind]) m.set(item, (m.get(item) ?? new Set()).add(ep.number));
    return [...m.entries()].map(([item, eps]) => ({ kind, item, episodes: [...eps].sort((a, b) => a - b) }));
  };
  return [...agg("props"), ...agg("wardrobe")];
}
