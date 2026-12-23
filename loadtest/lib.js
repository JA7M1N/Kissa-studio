import http from "k6/http";

export const BASE = __ENV.BASE_URL || "http://localhost:3000";
export const SLUG = __ENV.SLUG || "loadtest";
const cookies = JSON.parse(open("./cookies.json"));

/** Each virtual user gets its own session cookie (round-robin if fewer cookies than VUs). */
export function session() {
  const cookie = cookies[(__VU - 1) % cookies.length];
  return { headers: { Cookie: cookie, "Content-Type": "application/json" } };
}

export function get(path, s, tag) {
  return http.get(`${BASE}${path}`, { ...s, tags: { route: tag } });
}

export function send(method, path, body, s, tag) {
  return http.request(method, `${BASE}${path}`, body === undefined ? null : JSON.stringify(body), { ...s, tags: { route: tag } });
}
