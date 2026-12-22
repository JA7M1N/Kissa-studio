/** Data an export needs, loaded once (lib/server/exports.ts) and shared by every format. */
import type { Beat } from "../schemas/beats";
import type { Shot } from "../schemas/exports";
import type { Block } from "../schemas/script";

export interface ExportEpisode {
  id: string;
  number: number;
  title: string | null;
  status: string;
  version_id: string;
  version_no: number;
  ai_share_pct: number;
  est_total_ms: number;
  blocks: Block[];
  beat: Beat | null;
  shots: Shot[] | null;
}

export interface ExportData {
  series: { id: string; title: string; language: string; script: string; genre: string | null; logline: string | null };
  studio: string;
  credited_writers: string[];
  ai_disclosure: string;
  watermark?: string;
  include_beats: boolean;
  episodes: ExportEpisode[];
  bible: Record<string, unknown>;
  exported_at: string;
}
