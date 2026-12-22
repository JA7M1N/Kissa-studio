import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { fountainCharacter, toFountain } from "@/lib/exports/fountain";
import { byActor, byLocation, parseHeading, scenesOf } from "@/lib/exports/production";
import type { ExportData, ExportEpisode } from "@/lib/exports/types";
import { draftOutputSchema, type Block } from "@/lib/schemas/script";
import { normaliseBlocks } from "@/lib/script/checks";
import { estimate } from "@/lib/script/length";
import { SHEETS, buildWorkbook } from "@/worker/exports/xlsx";
import hi from "../fixtures/scripts/hi.json";
import hinglish from "../fixtures/scripts/hinglish-latn.json";

const GOLDEN = path.join(__dirname, "../fixtures/exports");
const UPDATE = process.env.UPDATE_GOLDEN === "1";

function ep(number: number, fx: unknown, extra: Partial<ExportEpisode> = {}): ExportEpisode {
  const blocks = estimate(normaliseBlocks(draftOutputSchema.parse(fx).blocks, []).blocks, 14).blocks;
  return { id: `e${number}`, number, title: `Ep ${number}`, status: "approved", version_id: `v${number}`, version_no: 1, ai_share_pct: 80, est_total_ms: 60000, blocks, beat: null, shots: null, ...extra };
}

function data(episodes: ExportEpisode[], language = "hi"): ExportData {
  return {
    series: { id: "s1", title: "हवेली के राज़", language, script: "Deva", genre: "revenge", logline: null },
    studio: "Kissa Test Studio",
    credited_writers: ["Asha Rao"],
    ai_disclosure: "AI-assisted drafting disclosed.",
    include_beats: false,
    episodes,
    bible: {},
    exported_at: "2026-12-23T00:00:00.000Z",
  };
}

function golden(name: string, actual: string) {
  const file = path.join(GOLDEN, name);
  if (UPDATE) writeFileSync(file, actual);
  expect(actual).toBe(readFileSync(file, "utf8"));
}

describe("Fountain", () => {
  it("forces Indic character names with @ and upper-cases Latin ones", () => {
    expect(fountainCharacter("Meera")).toBe("MEERA");
    expect(fountainCharacter("मीरा")).toBe("@मीरा");
    expect(fountainCharacter("அர்ஜுன்")).toBe("@அர்ஜுன்");
  });

  it("matches the Hindi golden file", () => golden("hi.fountain", toFountain(data([ep(1, hi)]))));
  it("matches the Hinglish golden file", () => golden("hinglish.fountain", toFountain({ ...data([ep(1, hinglish), ep(2, hinglish)], "hinglish"), series: { ...data([]).series, title: "Delivery Boy CEO", language: "hinglish", script: "Latn" } })));

  it("forces non-INT/EXT scene headings and uppercase action", () => {
    const blocks: Block[] = [
      { id: "1", type: "scene", text: "हवेली - रात" },
      { id: "2", type: "action", text: "BANG" },
      { id: "3", type: "dialogue", character: "Meera", parenthetical: "[whispers]", text: "Hi" },
    ];
    const f = toFountain(data([{ ...ep(1, hi), blocks }]));
    expect(f).toContain("\n.हवेली - रात\n");
    expect(f).toContain("\n!BANG\n");
    expect(f).toContain("MEERA\n(whispers)\nHi");
    expect(f).toBe(f.normalize("NFC"));
  });
});

describe("production views", () => {
  it("parses scene headings", () => {
    expect(parseHeading("INT. HAVELI COURTYARD - NIGHT")).toEqual({ location: "HAVELI COURTYARD", time: "NIGHT", interior: "INT" });
    expect(parseHeading("EXT. ROOFTOP")).toEqual({ location: "ROOFTOP", time: null, interior: "EXT" });
    expect(parseHeading("आंतरिक. हवेली का आँगन - रात")).toMatchObject({ location: "आंतरिक. हवेली का आँगन", time: "रात", interior: null });
  });

  it("groups a 10-episode series by location", () => {
    const LOCS = ["HAVELI", "OFFICE", "HOSPITAL"];
    const eps = Array.from({ length: 10 }, (_, i) => {
      const blocks: Block[] = [
        { id: "a", type: "scene", text: `INT. ${LOCS[i % 3]} - DAY` },
        { id: "b", type: "dialogue", character: "Meera", text: "x".repeat(28), est_ms: 2000 },
        { id: "c", type: "scene", text: "EXT. HAVELI - NIGHT" },
        { id: "d", type: "action", text: "Rain." },
      ];
      return { number: i + 1, blocks };
    });
    const g = byLocation(eps);
    expect(g.map((x) => x.location).sort()).toEqual(["HAVELI", "HOSPITAL", "OFFICE"]);
    const haveli = g.find((x) => x.location === "HAVELI")!;
    // every episode has the EXT haveli scene; eps 1,4,7,10 also open in the haveli
    expect(haveli.scenes).toHaveLength(14);
    expect(haveli.est_ms).toBe(10 * 2000 + 4 * 2000);
    expect(scenesOf(eps[0])[0]).toMatchObject({ lines: 1, characters: ["Meera"] });
    expect(byActor(eps)[0]).toMatchObject({ character: "Meera", lines: 10 });
  });
});

describe("Excel production sheet", () => {
  it("has the five sheets with frozen, filtered header rows", async () => {
    const shots = [{ shot_no: 1, block_ids: ["b1"], framing: "MCU" as const, vertical_note: "Tight", characters: ["Meera"], location: "Haveli", props: ["diya"], wardrobe: ["red saree"], est_seconds: 3 }];
    const buf = await buildWorkbook(data([ep(1, hi, { shots }), ep(2, hi)]));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual([...SHEETS]);
    const eps = wb.getWorksheet("Episodes")!;
    expect((eps.getRow(1).values as unknown[]).slice(1, 4)).toEqual(["Episode", "Title", "Status"]);
    expect(eps.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(eps.autoFilter).toBeTruthy();
    expect(eps.rowCount).toBe(3);
    expect(wb.getWorksheet("Shot List")!.getRow(2).getCell(3).value).toBe("MCU");
    const pw = wb.getWorksheet("Props & Wardrobe")!;
    expect(pw.getRow(2).values).toEqual([undefined, "Prop", "diya", "1"]);
    expect(eps.getRow(2).font?.name).toBe("Nirmala UI");
  });
});
