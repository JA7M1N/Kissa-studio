/** Excel production sheet (exceljs) for planning 2-day shoots. */
import ExcelJS from "exceljs";
import { byActor, byLocation, propsAndWardrobe, scenesOf } from "@/lib/exports/production";
import type { ExportData } from "@/lib/exports/types";

export const SHEETS = ["Episodes", "By Location", "By Actor", "Shot List", "Props & Wardrobe"] as const;
/** Nirmala UI ships with Windows and covers every Indic script; Excel falls back from it. */
const FONT = { name: "Nirmala UI", size: 11 };
const mins = (ms: number) => Math.round((ms / 60000) * 100) / 100;

function sheet(wb: ExcelJS.Workbook, name: string, columns: { header: string; key: string; width: number }[]) {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns;
  ws.getRow(1).font = { ...FONT, bold: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return ws;
}

function finish(ws: ExcelJS.Worksheet) {
  ws.eachRow((row, n) => {
    if (n > 1) row.font = FONT;
    row.alignment = { vertical: "top", wrapText: true };
  });
}

export async function buildWorkbook(data: ExportData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Kissa Studio";
  wb.created = new Date(data.exported_at);
  wb.title = data.series.title;

  const eps = sheet(wb, "Episodes", [
    { header: "Episode", key: "number", width: 9 },
    { header: "Title", key: "title", width: 28 },
    { header: "Status", key: "status", width: 11 },
    { header: "Est. duration (s)", key: "secs", width: 15 },
    { header: "Locations", key: "locations", width: 30 },
    { header: "Characters", key: "characters", width: 30 },
    { header: "Hook", key: "hook", width: 40 },
    { header: "Cliffhanger", key: "cliffhanger", width: 40 },
    { header: "AI share %", key: "ai", width: 10 },
  ]);
  for (const e of data.episodes) {
    const scenes = scenesOf(e);
    eps.addRow({
      number: e.number,
      title: e.title ?? "",
      status: e.status,
      secs: Math.round(e.est_total_ms / 1000),
      locations: [...new Set(scenes.map((s) => s.location))].join(", "),
      characters: [...new Set(scenes.flatMap((s) => s.characters))].join(", "),
      hook: e.beat?.hook.text ?? "",
      cliffhanger: e.beat?.cliffhanger.text ?? "",
      ai: e.ai_share_pct,
    });
  }
  finish(eps);

  const loc = sheet(wb, "By Location", [
    { header: "Location", key: "location", width: 30 },
    { header: "Episode", key: "episode", width: 9 },
    { header: "Scene", key: "scene", width: 7 },
    { header: "INT/EXT", key: "interior", width: 9 },
    { header: "Time", key: "time", width: 10 },
    { header: "Characters", key: "characters", width: 30 },
    { header: "Est. minutes", key: "minutes", width: 12 },
    { header: "Location total (min)", key: "total", width: 18 },
  ]);
  for (const g of byLocation(data.episodes)) {
    g.scenes.forEach((s, i) =>
      loc.addRow({
        location: g.location,
        episode: s.episode,
        scene: s.scene_no,
        interior: s.interior ?? "",
        time: s.time ?? "",
        characters: s.characters.join(", "),
        minutes: mins(s.est_ms),
        total: i === 0 ? mins(g.est_ms) : null,
      }),
    );
  }
  finish(loc);

  const act = sheet(wb, "By Actor", [
    { header: "Character", key: "character", width: 24 },
    { header: "Episodes", key: "episodes", width: 30 },
    { header: "Scenes", key: "scenes", width: 30 },
    { header: "Lines", key: "lines", width: 8 },
    { header: "Est. minutes", key: "minutes", width: 12 },
  ]);
  for (const a of byActor(data.episodes)) {
    act.addRow({ character: a.character, episodes: [...a.episodes].join(", "), scenes: [...a.scenes].join(", "), lines: a.lines, minutes: mins(a.est_ms) });
  }
  finish(act);

  const shots = sheet(wb, "Shot List", [
    { header: "Episode", key: "episode", width: 9 },
    { header: "Shot", key: "shot", width: 6 },
    { header: "Framing", key: "framing", width: 9 },
    { header: "Blocks", key: "blocks", width: 14 },
    { header: "Vertical note", key: "note", width: 36 },
    { header: "Characters", key: "characters", width: 24 },
    { header: "Location", key: "location", width: 24 },
    { header: "Props", key: "props", width: 24 },
    { header: "Wardrobe", key: "wardrobe", width: 24 },
    { header: "Est. seconds", key: "secs", width: 11 },
  ]);
  for (const e of data.episodes)
    for (const s of e.shots ?? [])
      shots.addRow({
        episode: e.number,
        shot: s.shot_no,
        framing: s.framing,
        blocks: s.block_ids.join(", "),
        note: s.vertical_note,
        characters: s.characters.join(", "),
        location: s.location,
        props: s.props.join(", "),
        wardrobe: s.wardrobe.join(", "),
        secs: s.est_seconds,
      });
  finish(shots);

  const pw = sheet(wb, "Props & Wardrobe", [
    { header: "Type", key: "kind", width: 10 },
    { header: "Item", key: "item", width: 30 },
    { header: "Episodes", key: "episodes", width: 30 },
  ]);
  for (const r of propsAndWardrobe(data.episodes)) pw.addRow({ kind: r.kind === "props" ? "Prop" : "Wardrobe", item: r.item, episodes: r.episodes.join(", ") });
  finish(pw);

  return Buffer.from(await wb.xlsx.writeBuffer());
}
