/* A store's brand colour, read from its own site (2026-12-23). Best effort: null when the site does not
   answer or shows no clear colour - the admin then picks it by hand, and the widget falls back to the
   colour of the store's cart button. Fetches only a public https host (no IPs, no private networks). */
import dns from "node:dns/promises";
import net from "node:net";

const TIMEOUT_MS = 5000, MAX_BYTES = 1_500_000, MAX_SHEETS = 4, MAX_HOPS = 3;

const privateIp = (ip) => {
  if (net.isIPv6(ip)) return !/^[23]/.test(ip);                 // only global unicast
  const [a, b] = ip.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19));
};

export async function fetchText(url, fetchImpl, lookup) {
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port || net.isIP(u.hostname) || u.hostname.startsWith("[")) return null;
    const addrs = await lookup(u.hostname, { all: true });
    if (!addrs.length || addrs.some((a) => privateIp(a.address))) return null;
    const res = await fetchImpl(u.href, {
      redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; brand-color)", Accept: "text/html,text/css" },
    });
    const to = res.status >= 300 && res.status < 400 && res.headers.get("location");
    if (to) { url = new URL(to, u).href; continue; }
    if (!res.ok || !res.body) return null;
    const chunks = []; let size = 0;
    for await (const c of res.body) { chunks.push(c); if ((size += c.length) > MAX_BYTES) break; }
    return { text: Buffer.concat(chunks).toString("utf8"), url: u.href };
  }
  return null;
}

/** "#abc" / "#aabbcc" / "rgb(1,2,3)" -> "#aabbcc", only for a real colour (not white, black or grey). */
export function brandish(value) {
  const v = String(value || "").trim().toLowerCase();
  let rgb = null, m;
  if ((m = /^#([0-9a-f]{3})$/.exec(v))) rgb = [...m[1]].map((c) => parseInt(c + c, 16));
  else if ((m = /^#([0-9a-f]{6})$/.exec(v))) rgb = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  else if ((m = /^rgb\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)\s*\)$/.exec(v))) rgb = [+m[1], +m[2], +m[3]];
  if (!rgb || rgb.some((x) => x > 255)) return null;
  const max = Math.max(...rgb), min = Math.min(...rgb);
  if (max < 60 || max - min < 50) return null;                  // black, white, grey, near-grey
  return "#" + rgb.map((x) => x.toString(16).padStart(2, "0")).join("");
}

const COLOR = "#[0-9a-fA-F]{6}\\b|#[0-9a-fA-F]{3}\\b|rgb\\([\\d\\s,]+\\)";
/* Social and payment brand colours ride along in most stylesheets and are nobody's store colour. */
const THIRD_PARTY = new Set(["#1877f2", "#3b5998", "#1da1f2", "#25d366", "#ff0000", "#0a66c2", "#e60023", "#e4405f", "#5a31f4", "#003087", "#009cde"]);

/** theme-color, then a CSS variable named after the brand, then the colour the site paints most. */
export function colorFrom(html, css) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    if (!/name\s*=\s*["']?(theme-color|msapplication-TileColor)/i.test(tag)) continue;
    const c = brandish(/content\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]);
    if (c) return c;
  }
  const all = html + "\n" + css;
  const named = new RegExp(`--[\\w-]*(?:brand|primary|accent|main)[\\w-]*\\s*:\\s*(${COLOR})`, "gi");
  for (const m of all.matchAll(named)) { const c = brandish(m[1]); if (c && !THIRD_PARTY.has(c)) return c; }
  const seen = new Map();
  for (const m of all.matchAll(new RegExp(`(?:color|background(?:-color)?|--[\\w-]+)\\s*:\\s*(${COLOR})`, "gi"))) {
    const c = brandish(m[1]);
    if (c && !THIRD_PARTY.has(c)) seen.set(c, (seen.get(c) || 0) + 1);
  }
  const top = [...seen.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 3 ? top[0] : null;
}

export async function detectColor(domain, { fetchImpl = fetch, lookup = dns.lookup } = {}) {
  try {
    let page = await fetchText(`https://${domain}/`, fetchImpl, lookup).catch(() => null);
    if (!page) page = await fetchText(`https://www.${domain}/`, fetchImpl, lookup);
    if (!page) return null;
    const hrefs = [...page.text.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0])
      .filter((t) => /rel\s*=\s*["']?stylesheet/i.test(t))
      .map((t) => /href\s*=\s*["']([^"']+)["']/i.exec(t)?.[1]).filter(Boolean).slice(0, MAX_SHEETS);
    const sheets = await Promise.all(hrefs.map((h) =>
      fetchText(new URL(h.replace(/&amp;/g, "&"), page.url).href, fetchImpl, lookup).catch(() => null)));
    return colorFrom(page.text, sheets.map((s) => s?.text || "").join("\n"));
  } catch { return null; }
}
