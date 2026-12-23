// 50 concurrent writers in the script editor (Prompt 20). Non-AI routes only.
import { check, sleep } from "k6";
import { BASE, SLUG, get, send, session } from "./lib.js";

const SERIES_ID = __ENV.SERIES_ID;

export const options = {
  scenarios: {
    editors: { executor: "ramping-vus", startVUs: 0, stages: [{ duration: "2m", target: 50 }, { duration: "6m", target: 50 }, { duration: "1m", target: 0 }] },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{route:episodes}": ["p(95)<500"],
    "http_req_duration{route:versions}": ["p(95)<500"],
    "http_req_duration{route:save}": ["p(95)<500"],
    "http_req_duration{route:lock}": ["p(95)<500"],
    "http_req_duration{route:comments}": ["p(95)<500"],
  },
};

export function setup() {
  if (!SERIES_ID) throw new Error("Set SERIES_ID");
  const s = session();
  const r = get(`/api/w/${SLUG}/series/${SERIES_ID}/episodes`, s, "episodes");
  const body = r.json();
  const eps = (body.episodes || body).map((e) => e.id);
  if (!eps.length) throw new Error(`No episodes found (${r.status})`);
  return { eps };
}

export default function editor(data) {
  const s = session();
  const eid = data.eps[(__VU - 1) % data.eps.length];
  get(`/api/w/${SLUG}/series/${SERIES_ID}/episodes`, s, "episodes");
  const v = get(`/api/w/${SLUG}/episodes/${eid}/versions`, s, "versions");
  check(v, { "versions 200": (r) => r.status === 200 });
  send("POST", `/api/w/${SLUG}/episodes/${eid}/lock`, {}, s, "lock");
  const versions = v.status === 200 ? v.json().versions || [] : [];
  const latest = versions[0] ? get(`/api/w/${SLUG}/episodes/${eid}/versions/${versions[0].id}`, s, "versions").json().version : null;
  // A writer edits for a while, autosaving every ~20 s.
  for (let i = 0; i < 3; i++) {
    sleep(15 + Math.random() * 10);
    if (!latest || !latest.content) continue;
    const blocks = latest.content.blocks.map((b) => (b.type === "action" ? { ...b, text: `${b.text} ` } : b));
    const r = send("POST", `/api/w/${SLUG}/episodes/${eid}/versions`, { blocks, base_version_id: null, force: true, label: "loadtest" }, s, "save");
    check(r, { "save ok": (x) => x.status < 300 });
    get(`/api/w/${SLUG}/episodes/${eid}/comments`, s, "comments");
  }
  send("DELETE", `/api/w/${SLUG}/episodes/${eid}/lock`, undefined, s, "lock");
}

export function handleSummary(d) {
  const routes = ["episodes", "versions", "save", "lock", "comments"];
  const lines = routes.map((r) => {
    const m = d.metrics[`http_req_duration{route:${r}}`];
    return m ? `${r.padEnd(10)} p95 ${m.values["p(95)"].toFixed(0)} ms` : `${r} (no data)`;
  });
  return { stdout: `\nBase: ${BASE}\n${lines.join("\n")}\nerrors: ${(d.metrics.http_req_failed.values.rate * 100).toFixed(2)}%\n` };
}
