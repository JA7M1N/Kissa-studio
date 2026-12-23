// 20 concurrent dub jobs (Prompt 20): measures enqueue latency and queue drain time.
import { check, sleep } from "k6";
import { Trend } from "k6/metrics";
import { SLUG, get, send, session } from "./lib.js";

const LID = __ENV.LOCALIZATION_ID;
const SERIES_ID = __ENV.SERIES_ID;
const drain = new Trend("dub_drain_seconds");
const jobTime = new Trend("dub_job_seconds");

export const options = {
  scenarios: { dubs: { executor: "per-vu-iterations", vus: 20, iterations: 1, maxDuration: "60m" } },
  thresholds: { "http_req_duration{route:dub_start}": ["p(95)<1500"], "http_req_duration{route:job}": ["p(95)<500"] },
};

export function setup() {
  if (!LID || !SERIES_ID) throw new Error("Set LOCALIZATION_ID and SERIES_ID");
  const r = get(`/api/w/${SLUG}/series/${SERIES_ID}/episodes`, session(), "episodes");
  const eps = (r.json().episodes || []).map((e) => e.id);
  if (eps.length < 20) console.warn(`Only ${eps.length} episodes; some VUs will dub the same episode`);
  return { start: Date.now(), eps };
}

export default function dub(data) {
  const s = session();
  const eid = data.eps[(__VU - 1) % data.eps.length];
  const t0 = Date.now();
  const r = send("POST", `/api/w/${SLUG}/localizations/${LID}/dub`, { episode_ids: [eid] }, s, "dub_start");
  check(r, { "dub accepted": (x) => x.status === 202 });
  if (r.status !== 202) return;
  const jobs = r.json().job_ids || [];
  for (const id of jobs) {
    for (;;) {
      sleep(5);
      const j = get(`/api/jobs/${id}`, s, "job");
      const state = j.status === 200 ? j.json().state : "unknown";
      if (state === "completed" || state === "failed" || state === "cancelled") {
        check(j, { "dub completed": () => state === "completed" });
        break;
      }
    }
  }
  jobTime.add((Date.now() - t0) / 1000);
}

export function teardown(data) {
  drain.add((Date.now() - data.start) / 1000);
}
