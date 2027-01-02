/* =============================================================================
   PEAR / MERIDIAN - secure backend proxy for Decart Lucy VTON (realtime)
   -----------------------------------------------------------------------------
   Token-minting strategy (three-tier waterfall, most to least specific):

     Tier 1 - SDK  : decart.tokens.create({ expiresIn, allowedModels })
     Tier 2 - REST : POST https://api.decart.ai/v1/realtime/tokens
     Tier 3 - REST : POST https://api.decart.ai/v1/client/tokens

   Each tier logs the full Decart response body on failure so the exact
   upstream error is visible in the server terminal.  The browser always
   receives a clean JSON object - either { apiKey, expiresAt, model } or
   { error, message, decart_status, decart_body }.

   Endpoints exposed by this server:
     POST|GET /api/realtime-token   → ephemeral ek_… token
     POST|GET /api/tryon            → alias (blueprint-compatible)
     GET      /api/health           → diagnostics
   ============================================================================ */

import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDecartClient } from "@decartai/sdk";
import { logTryOn } from "./lib/sheets.js";
import { createBrandHandlers } from "./lib/brands.js";
import { createOutreachHandlers } from "./lib/outreach.js";
import { createGoogle } from "./lib/google.js";
import { createMeetingHandlers } from "./lib/meetings.js";
import { createProfileHandlers } from "./lib/profile.js";
import { createPush } from "./lib/push.js";
import { createWidget, thenNext } from "./lib/widget.js";
import { createTaskHandlers } from "./lib/tasks.js";
import { createChannelTasks } from "./lib/channel-tasks.js";
import { mountConnector } from "./lib/connector.js";
import { createOAuth } from "./lib/oauth.js";
import { createMcp } from "./lib/mcp.js";
import { createSecondFactor } from "./lib/second-factor.js";
import { createPeople, mayOpen } from "./lib/people.js";
import { allRows } from "./lib/admin-handler.js";
import { authSupabase, appSupabase } from "./lib/supabase.js";
import { parsePairs, resolveScope, deriveStoreName, effectiveStore } from "./lib/store-scope.js";
import { summarizeSizeHesitation } from "./lib/size-hesitation.js";
import { buildDistributions } from "./lib/distributions.js";

logTryOn({ garmentName: "Local Test Shirt", size: "XL" }).catch(e => console.error("Sheets test failed:", e.message));

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ── environment ─────────────────────────────────────────────────────────── */
const KEY_SOURCE =
  (process.env.DECART_API_KEY    && "DECART_API_KEY") ||
  (process.env.DESCARTES_API_KEY && "DESCARTES_API_KEY") ||
  null;
const API_KEY  = process.env.DECART_API_KEY || process.env.DESCARTES_API_KEY || "";
const PORT     = Number(process.env.PORT) || 3000;
const VTON_MODEL  = process.env.DECART_VTON_MODEL  || "lucy-vton-latest";
const TOKEN_TTL   = Math.min(3600, Math.max(1, Number(process.env.DECART_TOKEN_TTL) || 600));
const ALLOWED_ORIGINS = (process.env.DECART_ALLOWED_ORIGINS || "")
  .split(",").map((s) => s.trim()).filter(Boolean);

/* Admin authorization allowlist. requireAdminAuth() only accepts a Supabase Auth
   JWT whose verified email is in this list. Without it, ANY account that can sign
   up against the public anon key would pass the auth check (authentication ≠
   authorization). Set ADMIN_EMAILS in .env AND in your Vercel env vars:
     ADMIN_EMAILS=you@example.com,partner@example.com                            */
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || "")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

/* ── Per-merchant store access (multi-tenancy) ────────────────────────────────
   Maps a merchant's login email to the ONE store_name they may see. Format is
   comma-separated email:store pairs — set it in .env AND in the Vercel project:

     STORE_ACCESS=buyer@fox.co.il:FOX,ops@adidas.com:adidas

   Two distinct roles come out of this, and the difference is the whole security
   model:

     SUPER-ADMIN — email in ADMIN_EMAILS. Sees every store, unfiltered. This is
       PEAR staff, and it is what keeps today's dashboard working unchanged.
     MERCHANT    — email in STORE_ACCESS (and NOT in ADMIN_EMAILS). Every query
       is hard-filtered to their single store_name, server-side.

   ADMIN_EMAILS wins if an address appears in both, so a staff member cannot be
   accidentally demoted into a single-store view by a stray STORE_ACCESS entry.

   The store name is NOT taken from the request. It is derived here, from the
   verified email on the token, precisely so that a merchant cannot widen their
   own scope by passing a query parameter. */
const STORE_ACCESS = parsePairs(process.env.STORE_ACCESS);

/* Password-reset allowlist — a DELIBERATELY separate, narrower list than
   ADMIN_EMAILS. Being able to read the dashboard and being able to seize an
   account by resetting its password are different privileges, so the second one
   is not inherited from the first. Override with PASSWORD_RESET_EMAILS (same
   comma-separated form) to change it without a redeploy.

   These are addresses, not credentials — nothing here is secret, so hardcoding
   the default is not a leak. The security property comes from the check being
   performed HERE, server-side, before anything is emailed.

   SCOPE — read this before treating the allowlist as absolute. It gates THIS
   endpoint, which is the only path the UI uses. It cannot gate Supabase's own
   /auth/v1/recover endpoint: the anon key is public by design (it ships in
   admin.js), so anyone can POST to Supabase directly and ask for a recovery
   mail for any address. What actually contains that:
     • recovery only ever emails an EXISTING Supabase user, so keep the Auth →
       Users table limited to real admins;
     • Supabase enforces its own per-address send limits;
     • possessing the emailed code still requires access to that inbox.
   Treat this list as "who can drive reset from our UI", and the Supabase user
   table as the real boundary. Keep the two in agreement.                       */
const PASSWORD_RESET_EMAILS = (
  process.env.PASSWORD_RESET_EMAILS || "grtnryyr@gmail.com,itaiarazi99@gmail.com"
).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

/* ── Express setup ───────────────────────────────────────────────────────── */
const app = express();
app.use(express.json({ limit: "8mb" }));
app.disable("x-powered-by");
app.set("trust proxy", true);   // Vercel/edge sets X-Forwarded-For; needed for req.ip + rate limiting

/* ── Security headers (all responses) ──────────────────────────────────────────
   Applied globally so HTML pages (not just /api) carry hardening headers. The
   admin dashboard additionally gets strict anti-framing + no-store to defeat
   clickjacking and stop the (login-gated) page being cached on shared machines.
   The rest of the site allows same-origin framing so the storefront can embed the
   fitting room (its "back to store" link uses target="_top", implying embedding). */
app.use((req, res, next) => {
  res.header("X-Content-Type-Options", "nosniff");
  res.header("Referrer-Policy", "strict-origin-when-cross-origin");
  res.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  const isAdmin = /(^|\/)admin(\.html|\.js|\.css)?(\/|$)/i.test(req.path) || /^\/oauth/i.test(req.path);
  // The fitting room is embedded cross-origin by the pear-widget.js modal on
  // third-party store pages, so it (and the widget assets) must be frameable
  // from anywhere. It is a public, unauthenticated surface - the clickjacking
  // protections stay in force on the admin dashboard and the rest of the site.
  const isEmbeddable = /^\/(fitting-room|widget)(\/|$)/i.test(req.path);
  if (isAdmin) {
    res.header("X-Frame-Options", "DENY");
    res.header("Content-Security-Policy", "frame-ancestors 'none'");
    res.header("Cache-Control", "no-store, no-cache, must-revalidate");
  } else if (isEmbeddable) {
    res.header("Content-Security-Policy", "frame-ancestors *");
    // Same no-store guarantee as /admin above: the fitting-room HTML/JS/CSS iterate
    // fast (active demo work) and are embedded via <iframe>/<script src> on third-party
    // pages we don't control the caching of, so nothing here should ever be served
    // from a browser/CDN/proxy cache - every load must hit the origin fresh. Query
    // strings (id/itemType/color/img) are irrelevant once caching is off outright.
    res.header("Cache-Control", "no-store, no-cache, must-revalidate");
  } else {
    res.header("X-Frame-Options", "SAMEORIGIN");
    res.header("Content-Security-Policy", "frame-ancestors 'self'");
  }
  next();
});

/* ── Lightweight in-memory rate limiter ────────────────────────────────────────
   Sliding-window per client IP. NOTE: on serverless (Vercel) each warm instance
   keeps its own counters, so this is a best-effort brake against casual flooding
   /brute-forcing, not a distributed guarantee. For hard limits put a shared store
   (Upstash/Redis) or the platform WAF in front. Still, it meaningfully raises the
   cost of registration spam, session-table flooding, and token-mint abuse. */
function rateLimit({ windowMs, max }) {
  const hits = new Map();   // ip -> [timestamps]
  return (req, res, next) => {
    const ip =
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 5000) {                 // opportunistic cleanup of idle IPs
      for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    }
    if (arr.length > max) {
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({ error: "rate_limited", message: "Too many requests slow down." });
    }
    next();
  };
}

// Per-surface limiters (generous enough to never bother a real user).
const tokenLimiter    = rateLimit({ windowMs: 60_000, max: 30 });   // ek_ token mint - costs money
const sessionLimiter  = rateLimit({ windowMs: 60_000, max: 40 });   // session-log ingest
const userLimiter     = rateLimit({ windowMs: 60_000, max: 20 });   // user registration
const trackLimiter    = rateLimit({ windowMs: 60_000, max: 60 });   // analytics ping
const proxyLimiter    = rateLimit({ windowMs: 60_000, max: 120 });  // image proxy
const authLimiter     = rateLimit({ windowMs: 60_000, max: 10 });   // admin login - brake password guessing
const resetLimiter    = rateLimit({ windowMs: 15 * 60_000, max: 5 }); // password reset - per IP, tighter than login
const classifyLimiter = rateLimit({ windowMs: 60_000, max: 20 });   // garment front/back classification - calls Gemini
const ingestLimiter   = rateLimit({ windowMs: 60_000, max: 120 });  // outreach agents, and a brake on guessing their secret
const inviteLimiter   = rateLimit({ windowMs: 60_000, max: 20 });   // invite text and meeting preparation - call a paid model
const storeCatalogLimiter = rateLimit({ windowMs: 60_000, max: 30 }); // "Complete the Look" store-scoped catalog reads

/* ── CORS enforcement ────────────────────────────────────────────────────────
   The fitting room is PUBLICLY ACCESSIBLE to any anonymous visitor - no login
   or account is required. CORS is used solely to ensure API calls originate
   from our storefront domain, not from third-party scrapers or abusers.

   Production: set DECART_ALLOWED_ORIGINS to your live domain(s), e.g.:
     DECART_ALLOWED_ORIGINS=https://yourstore.vercel.app,https://yourshop.myshopify.com
   Dev / unset: all origins are allowed (with a one-time startup warning) so a
   missing env var never silently breaks a live deployment.

   WebRTC transport: DTLS/SRTP is mandated by the WebRTC spec and enforced by
   the browser - all peer-connection media is end-to-end encrypted regardless
   of this server's config.
   Zero-retention: this proxy never receives, buffers, or persists user images,
   WebRTC frames, or body measurements.  It only mints short-lived ek_ tokens;
   all sensitive data flows over the encrypted peer channel to Decart's servers. */
const ORIGINS_LOCKED = ALLOWED_ORIGINS.length > 0;

const isOriginAllowed = (origin, reqHost) => {
  if (!origin) return true;              // same-origin / server-to-server requests
  if (!ORIGINS_LOCKED) return true;      // open fallback - env var not configured yet
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  // Auto-allow the server's own host so a fetch() from /fitting-room/ to
  // /api/realtime-token always works on any Vercel URL, preview deployment,
  // or custom domain without needing to update DECART_ALLOWED_ORIGINS.
  if (reqHost &&
      (origin === `https://${reqHost}` || origin === `http://${reqHost}`)) return true;
  return false;
};

/* /api/classify-images is called cross-origin FROM the third-party store's own
   domain (fox.co.il, etc.) by widget/pear-widget.js's classifyImages() - by
   design that call must succeed from ANY storefront, unlike the rest of /api
   which is deliberately locked to our own storefront via DECART_ALLOWED_ORIGINS.
   When ORIGINS_LOCKED is on and the store's origin isn't allowlisted, the
   origin-lock below used to reject it - both the OPTIONS preflight (403, via
   `allowed ? 204 : 403`) and the real POST (403 with ACAO: "null") - which the
   browser surfaces as a CORS failure (ERR_FAILED) exactly as reported. This is
   the ONLY origin-lock bypass; every other /api route keeps the existing
   DECART_ALLOWED_ORIGINS enforcement below, completely untouched. */
const PUBLIC_API_PATHS = new Set(["/classify-images"]);   // mount-relative (see app.use("/api", …) below)

app.use("/api", (req, res, next) => {
  const origin = req.headers.origin || "";
  const isPublicEndpoint = PUBLIC_API_PATHS.has(req.path);
  const allowed = isPublicEndpoint || isOriginAllowed(origin, req.headers.host);

  if (isPublicEndpoint) {
    res.header("Access-Control-Allow-Origin", "*");
  } else if (origin) {
    res.header("Access-Control-Allow-Origin", allowed ? origin : "null");
  }
  res.header("Vary",                          "Origin");
  res.header("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Max-Age",       "600");
  res.header("X-Content-Type-Options",       "nosniff");
  res.header("Referrer-Policy",              "strict-origin-when-cross-origin");

  if (req.method === "OPTIONS") return res.sendStatus(allowed ? 204 : 403);
  if (!allowed) {
    console.warn(
      `[cors] blocked: origin="${origin}" host="${req.headers.host}" ` +
      `allowed=[${ALLOWED_ORIGINS.join(", ") || "(none)"}]`
    );
    return res.status(403).json({ error: "forbidden", message: "Origin not allowed." });
  }
  // The path alone: Google's callback carries a one-time login code in its query.
  console.log(`[api] ${req.method} ${req.originalUrl.split("?")[0]}`);
  next();
});

/* ── Shopper routes closed on this host ──────────────────────────────────────
   This server still carries its old copies of the routes that cost money. They know
   nothing about brand passes or monthly limits, so leaving them open is a way around
   the guard on the product's server (app.pear-ai.io, Pear lib/brands.js), which is the
   only one that answers them now. */
app.all(["/api/realtime-token", "/api/tryon", "/api/classify-images"], (_req, res) =>
  res.status(410).json({ error: "gone", message: "This route is served by the PEAR app, not the admin." })
);

/* ── SDK client (holds the permanent key - never sent to the browser) ─────── */
let decart = null;
if (API_KEY && /^(?:one)?dct_|^dct_last-/.test(API_KEY)) {
  try {
    decart = createDecartClient({ apiKey: API_KEY });
    console.log(`✓ Decart SDK client initialised (key from ${KEY_SOURCE}).`);
  } catch (err) {
    console.error("✗ Decart SDK init failed:", err?.message || err);
  }
} else {
  console.warn(
    "⚠ No valid Decart key found in DECART_API_KEY or DESCARTES_API_KEY.\n" +
    "  Set DECART_API_KEY in .env (copy from platform.decart.ai → API Keys).\n" +
    "  /api/realtime-token will return 503 until a key is configured."
  );
}

/* ── Tier 1: SDK ─────────────────────────────────────────────────────────── */
async function trySDK() {
  if (!decart) throw Object.assign(new Error("SDK not initialised"), { tier: "sdk" });

  const opts = { expiresIn: TOKEN_TTL, allowedModels: [VTON_MODEL] };
  if (ALLOWED_ORIGINS.length) opts.allowedOrigins = ALLOWED_ORIGINS;

  let token;
  try {
    token = await decart.tokens.create(opts);
  } catch (errScoped) {
    console.warn(`[tier1-sdk] scoped create failed: ${errScoped?.message || errScoped}`);
    token = await decart.tokens.create();   // bare call - no scope
  }

  if (!token?.apiKey) throw Object.assign(new Error("SDK returned no apiKey"), { tier: "sdk" });
  console.log("[tier1-sdk] ✓ token minted via SDK");
  return {
    apiKey:      token.apiKey,
    expiresAt:   token.expiresAt   ?? null,
    permissions: token.permissions ?? null,
  };
}

/* ── Tier 2 & 3: direct REST ─────────────────────────────────────────────── */
const REST_ENDPOINTS = [
  "https://api.decart.ai/v1/realtime/tokens",  // 2026 realtime endpoint
  "https://api.decart.ai/v1/client/tokens",    // legacy client endpoint
];

async function tryREST(url) {
  const body = JSON.stringify({ model: VTON_MODEL, expires_in: TOKEN_TTL });
  console.log(`[rest] POST ${url}`);

  const resp = await fetch(url, {
    method:  "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-KEY":    API_KEY,
      "Authorization": `Bearer ${API_KEY}`,
    },
    body,
  });

  const rawText = await resp.text();

  if (!resp.ok) {
    // Log the full upstream response so the exact Decart error is visible.
    console.error(
      `[rest] ✗ ${url} → HTTP ${resp.status}\n` +
      `  response body: ${rawText}`
    );
    const err = new Error(`Decart ${resp.status} from ${url}`);
    err.decart_status = resp.status;
    err.decart_body   = rawText;
    err.tier          = "rest";
    throw err;
  }

  let parsed;
  try { parsed = JSON.parse(rawText); } catch (_) {
    throw Object.assign(new Error("Decart returned non-JSON"), { tier: "rest", decart_body: rawText });
  }

  // Accept either { apiKey } (SDK-style) or { api_key } (REST-style)
  const apiKey = parsed.apiKey || parsed.api_key || parsed.token || parsed.key;
  if (!apiKey) {
    console.error(`[rest] ✗ ${url} → no apiKey field in response: ${rawText}`);
    throw Object.assign(new Error("Decart response has no apiKey field"), { tier: "rest", decart_body: rawText });
  }

  console.log(`[rest] ✓ token minted via ${url}`);
  return {
    apiKey,
    expiresAt:   parsed.expiresAt ?? parsed.expires_at ?? null,
    permissions: parsed.permissions                    ?? null,
  };
}

/* ── Waterfall: SDK → REST endpoints in order ────────────────────────────── */
async function mintTokenWaterfall() {
  // Tier 1
  try { return await trySDK(); } catch (e) {
    console.warn(`[waterfall] SDK failed (${e.message}), trying REST fallback…`);
  }

  // Tier 2 + 3
  let lastErr;
  for (const url of REST_ENDPOINTS) {
    try { return await tryREST(url); } catch (e) {
      lastErr = e;
      console.warn(`[waterfall] ${url} failed, trying next…`);
    }
  }

  // All tiers exhausted - surface the last error
  const err = lastErr || new Error("All token-mint strategies failed");
  err.allFailed = true;
  throw err;
}

/* ── Express handler ─────────────────────────────────────────────────────── */
async function mintToken(req, res) {
  console.log(`[realtime-token] ${req.method} ${req.originalUrl} - request received`);
  if (!API_KEY) {
    return res.status(503).json({
      error:   "decart_unconfigured",
      message: "Server has no Decart API key (set DECART_API_KEY in .env).",
    });
  }

  try {
    const token = await mintTokenWaterfall();
    return res.json({ ...token, model: VTON_MODEL });
  } catch (err) {
    console.error("[mintToken] all tiers failed:", err?.message || err);
    return res.status(502).json({
      error:        "token_mint_failed",
      message:      err?.message || "Could not mint a Decart client token.",
      decart_status: err?.decart_status ?? null,
      decart_body:   err?.decart_body   ?? null,
    });
  }
}

/* ── Routes ──────────────────────────────────────────────────────────────── */
function mountTokenRoute(p) {
  app.route(p)
    .get(tokenLimiter, mintToken)
    .post(tokenLimiter, mintToken)
    .all((_req, res) =>
      res.set("Allow", "GET, POST, OPTIONS").status(405).json({
        error:   "method_not_allowed",
        message: `Use GET or POST on ${p}. If you're getting 405, make sure the page is ` +
                 `served by THIS Express server: http://localhost:${PORT}/fitting-room/`,
      })
    );
}

mountTokenRoute("/api/realtime-token");
mountTokenRoute("/api/tryon");

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, decart: !!decart, model: VTON_MODEL, keySource: KEY_SOURCE, ttl: TOKEN_TTL });
});

app.get("/api/speed-probe", (_req, res) => {
  const payload = Buffer.alloc(102_400); // 100 KB calibration payload for bandwidth check
  res
    .set("Content-Type", "application/octet-stream")
    .set("Cache-Control", "no-store, no-cache, must-revalidate")
    .set("Pragma", "no-cache")
    .send(payload);
});

/* ── Analytics: log a garment try-on to Google Sheets ───────────────────────── */
app.post("/api/track-tryon", trackLimiter, async (req, res) => {
  const { garmentId, garmentName, garmentType, subType, size } = req.body || {};
  const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.ip || "";
  try {
    await logTryOn({ garmentId, garmentName, garmentType, subType, size, ip });
    console.log("[track-tryon] sheet row written");
    res.json({ ok: true });
  } catch (err) {
    console.error("[track-tryon] sheet write failed:", err?.message);
    res.json({ ok: false, error: err?.message });
  }
});

/* ── Debug: verify Sheets env vars and write a test row (admin-only) ──────────
   Gated behind requireAdminAuth: it previously exposed the Google Sheet ID and the
   service-account email to any anonymous caller and let anyone write test rows.
   Env-var VALUES are no longer echoed - only presence - even to admins. */
app.get("/api/test-sheets", requireAdminAuth, requireSuperAdmin, async (req, res) => {
  const sheetId = process.env.GOOGLE_SHEET_ID;
  const email   = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key     = process.env.GOOGLE_PRIVATE_KEY;
  const envCheck = {
    GOOGLE_SHEET_ID:              sheetId ? "✓ present" : "✗ MISSING",
    GOOGLE_SERVICE_ACCOUNT_EMAIL: email   ? "✓ present" : "✗ MISSING",
    GOOGLE_PRIVATE_KEY:           key     ? "✓ present" : "✗ MISSING",
  };
  if (!sheetId || !email || !key) {
    return res.json({ ok: false, envCheck, error: "Missing env vars - check Vercel settings" });
  }
  try {
    await logTryOn({ garmentId: "test", garmentName: "TEST", garmentType: "test", subType: "test", size: "test", ip: req.ip });
    res.json({ ok: true, envCheck, message: "Row written successfully - check the sheet!" });
  } catch (err) {
    res.json({ ok: false, envCheck, error: err?.message });
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   ADMIN DASHBOARD - session-log ingest + read API (OPEN ACCESS)
   ---------------------------------------------------------------------------
   The password/login gate has been removed: the admin endpoints below respond
   directly with no auth header required. Session rows persist in Supabase
   (lib/supabase.js), shared and durable across all server instances.
   ══════════════════════════════════════════════════════════════════════════ */

/* ── Session persistence ──────────────────────────────────────────────────────
   Durable storage via Supabase (Postgres). Survives cold starts, redeploys,
   and is shared across all server instances. Requires the `sessions` table
   created by supabase_setup.sql, in the APP DATA project:
     APP_SUPABASE_URL              - Supabase Dashboard → Settings → API
     APP_SUPABASE_SERVICE_ROLE_KEY - Supabase Dashboard → Settings → API
   NOT the SUPABASE_* pair — those name the admin AUTH project, which holds no
   application tables. Reading data from it is what produced a dashboard that
   rendered empty with no error at all. See lib/supabase.js.
   ──────────────────────────────────────────────────────────────────────────── */
console.log(`[sessions] data backend: ${appSupabase ? "Supabase (app project)" : "DISABLED (APP_SUPABASE_* missing)"}`);
console.log(`[admin-auth] auth backend: ${authSupabase ? "Supabase (auth project)" : "DISABLED (SUPABASE_* missing)"}`);

/* What SUPABASE-ish env names this process can actually see, e.g.
   ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_URL"]. This is the single most useful
   diagnostic fact when a client is null: it separates "the variable was never
   set on this deployment" from "it was set under a name that doesn't quite
   match" (APP_SUPBASE_URL, trailing space, wrong casing) — two very different
   fixes that an "unconfigured" message alone cannot distinguish. */
function visibleSupabaseEnvNames() {
  return Object.keys(process.env).filter((k) => /SUPABASE/i.test(k)).sort();
}

/* Guards for the two clients. When a client is null (env vars missing) these
   return a clear 503 instead of dereferencing null and crashing. Each returns
   true once it has sent the response, so the caller should `return`.

   They are deliberately separate: the app-data client being down must not block
   admin token verification, and vice versa. Naming the right variable in the
   message is the difference between a one-minute fix and an afternoon.

   The message string itself carries the env-name list and the Vercel
   environment/deployment. admin.js renders res.body.message verbatim into the
   dashboard's error banner (see loadSessions' catch block), so this turns "data
   not configured" — which says nothing about WHY — into something that answers
   the question on screen, with no DevTools step required. Full detail, with key
   roles and project-ref matching, is still at GET /api/admin/diagnostics. */
function unavailableMessage(missingVars) {
  const seen = visibleSupabaseEnvNames();
  const seenPart = seen.length
    ? `Visible SUPABASE-ish vars on this deployment: ${seen.join(", ")}.`
    : "No SUPABASE-ish env vars are visible to this process at all.";
  const env = process.env.VERCEL_ENV || "local";
  const depl = process.env.VERCEL_URL ? ` (${process.env.VERCEL_URL})` : "";
  return `${missingVars} not set on THIS deployment [${env}${depl}]. ${seenPart} ` +
         "If you already added it in Vercel: (1) confirm it is on the project that " +
         "serves this exact domain, not a different project, and (2) Redeploy — " +
         "saving an env var does not restart already-running deployments.";
}

function storageUnavailable(res) {
  if (appSupabase) return false;
  res.status(503).json({
    ok: false,
    error: "storage_unconfigured",
    message: unavailableMessage("APP_SUPABASE_URL / APP_SUPABASE_SERVICE_ROLE_KEY"),
  });
  return true;
}

function authUnavailable(res) {
  if (authSupabase) return false;
  res.status(503).json({
    ok: false,
    error: "auth_unconfigured",
    message: unavailableMessage("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY"),
  });
  return true;
}

/* Project ref of the Supabase instance this server verifies tokens against, e.g.
   "abcdefgh" from https://abcdefgh.supabase.co. Used only to explain auth
   failures - the actual verification is always getUser() against Supabase. */
const SUPABASE_PROJECT_REF =
  (String(process.env.SUPABASE_URL || "").match(/^https:\/\/([^.]+)\./) || [])[1] || "";

/* Decode a JWT payload WITHOUT verifying it, for diagnostics only. Never used to
   make an auth decision - getUser() above is the only thing trusted to do that.
   Signature is deliberately not checked: the point is to describe a token that
   verification has ALREADY rejected. */
function describeJwt(token) {
  try {
    const payload = JSON.parse(
      Buffer.from(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")
    );
    const iss = payload.iss || "";
    return {
      iss,
      ref: (iss.match(/^https:\/\/([^.]+)\./) || [])[1] || payload.ref || "",
      expired: typeof payload.exp === "number" ? payload.exp * 1000 < Date.now() : null,
      expiresAt: payload.exp ? new Date(payload.exp * 1000).toISOString() : null,
    };
  } catch {
    return { iss: "", ref: "", expired: null, expiresAt: null };
  }
}

/* Boot-time consistency check. A service-role key from a different project than
   SUPABASE_URL makes every getUser() fail with an opaque 401 at request time;
   saying so at startup turns that into a one-line fix. Decodes the key's public
   payload only - the secret is never logged. */
(function verifyServerSupabaseConfig() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_PROJECT_REF) return;
  const info = describeJwt(process.env.SUPABASE_SERVICE_ROLE_KEY);
  let role = "";
  try {
    role = JSON.parse(Buffer.from(
      String(process.env.SUPABASE_SERVICE_ROLE_KEY).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"),
      "base64").toString("utf8")).role || "";
  } catch { /* not a JWT - nothing useful to say */ }
  if (info.ref && info.ref !== SUPABASE_PROJECT_REF) {
    console.error(
      `[supabase] CONFIG MISMATCH — SUPABASE_URL is project "${SUPABASE_PROJECT_REF}" but ` +
      `SUPABASE_SERVICE_ROLE_KEY belongs to "${info.ref}". Admin auth will 401 on every request.`
    );
  }
  if (role && role !== "service_role") {
    console.error(
      `[supabase] SUPABASE_SERVICE_ROLE_KEY has role "${role}", expected "service_role". ` +
      "An anon key cannot verify other users' tokens."
    );
  }
})();

/* Sign-in mail. pear-ai.io is the domain verified for sending; the shared address behind it
   reaches only the Resend account's own owner. */
async function sendSecurityMail(to, subject, lines) {
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY not configured");
  const e = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const html = `<div dir="rtl" style="font-family:sans-serif;max-width:440px;margin:0 auto;padding:32px;color:#111;line-height:1.6"><h2 style="margin:0 0 12px">PEAR Admin</h2>${lines.map((l) => l.code
    ? `<div dir="ltr" style="background:#f4f4f1;border-radius:12px;padding:22px;text-align:center;font-size:30px;font-weight:700;letter-spacing:6px">${e(l.code)}</div>`
    : `<p style="margin:14px 0">${e(l)}</p>`).join("")}</div>`;
  let status = 0;
  for (const from of [process.env.RESEND_FROM || "PEAR Admin <admin@pear-ai.io>", "PEAR Admin <onboarding@resend.dev>"]) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(10_000),
      headers: { "Authorization": `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, html }),
    });
    if (r.ok) return;
    status = r.status;
    if (status !== 403) break;                       // 403: this key may not send from that domain
  }
  throw new Error(`resend_${status}`);
}
/* Everyone who may enter besides ADMIN_EMAILS (lib/people.js), and the mail when they do. */
const people = createPeople({ getClient: () => appSupabase, owners: ADMIN_EMAILS, sendMail: sendSecurityMail });
const secondFactor = createSecondFactor({
  getAuth: () => authSupabase, secret: process.env.SUPABASE_SERVICE_ROLE_KEY, sendMail: sendSecurityMail, adminEmails: ADMIN_EMAILS,
  others: () => people.emails(), onEnter: (req, how) => people.entered(req, how), onReset: (email) => widget.forget(email),
});

/* ── Admin auth middleware - verifies Supabase Auth JWT + admin allowlist ───────
   Two independent checks, both required:
     1. AUTHENTICATION - the Bearer token is a valid, unexpired Supabase Auth JWT
        (verified server-side via getUser()).
     2. AUTHORIZATION  - the token's verified email is in ADMIN_EMAILS, or on the people
        list with its access on (lib/people.js; req.person then says what it may open). This is the
        critical second gate: the fitting room ships the PUBLIC anon key, so anyone
        who signs up against it gets a valid JWT. Without the allowlist, "logged in"
        would equal "admin" and any member of the public could read all PII and wipe
        the sessions table.
     3. SECOND FACTOR  - everyone must also have used a passkey in this session
        (lib/second-factor.js). Email and password alone open nothing.
   On success the verified email is attached as req.adminEmail for audit logging. */
function requireAdminAuth(req, res, next) { return adminAuth(true, req, res, next); }
function requirePassword(req, res, next)  { return adminAuth(false, req, res, next); }   // the passkey steps alone: they are how the second check is earned
async function adminAuth(secondCheck, req, res, next) {
  if (authUnavailable(res)) return;   // no auth client → can't verify → fail closed
  const auth  = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    return res.status(401).json({ ok: false, error: "unauthorized", message: "Missing auth token." });
  }
  try {
    const { data: { user }, error } = await authSupabase.auth.getUser(token);
    if (error || !user) {
      // Name the fault. A bare "invalid token" is indistinguishable between an
      // expired session, a token minted by a DIFFERENT Supabase project, and a
      // malformed header - and the project-mismatch case (browser hardcodes one
      // project, server env points at another) rejects perfectly valid tokens.
      const info = describeJwt(token);
      console.error("[admin-auth] getUser rejected the token", {
        supabaseError: error?.message || "(no user returned)",
        status:        error?.status,
        tokenIssuer:   info.iss || "(unparseable)",
        serverProject: SUPABASE_PROJECT_REF || "(SUPABASE_URL unset)",
        tokenProject:  info.ref || "(unparseable)",
        expired:       info.expired,
        expiresAt:     info.expiresAt,
      });
      if (info.ref && SUPABASE_PROJECT_REF && info.ref !== SUPABASE_PROJECT_REF) {
        console.error(
          `[admin-auth] PROJECT MISMATCH — this token was issued by Supabase project ` +
          `"${info.ref}" but the server verifies against "${SUPABASE_PROJECT_REF}". ` +
          `The browser's SUPABASE_URL in admin.js and the server's SUPABASE_URL / ` +
          `SUPABASE_SERVICE_ROLE_KEY must point at the SAME project.`
        );
      } else if (info.expired) {
        console.error("[admin-auth] token is expired — the client should refresh and retry.");
      }
      return res.status(401).json({
        ok: false, error: "unauthorized", message: "Invalid or expired token.",
        // Lets the client decide whether a refresh-and-retry is worth attempting.
        // Says nothing an unauthenticated caller could not already determine.
        reason: info.expired ? "token_expired" : "token_rejected",
      });
    }
    const email = (user.email || "").toLowerCase();
    if (ADMIN_EMAILS.length === 0) {
      // FAIL CLOSED. This used to fail open "for backward compatibility", which
      // was survivable only because /api/admin/check-auth separately required a
      // password from ADMIN_PASSWORDS before anyone could obtain a session at
      // all. Sign-in is now plain Supabase signInWithPassword against the public
      // anon key, so that second gate is gone: failing open here would authorize
      // ANY Supabase Auth user in the project as a full admin.
      console.error(
        "[admin-auth] ADMIN_EMAILS is empty - refusing all admin access. " +
        "Set ADMIN_EMAILS (comma-separated) in .env and in the Vercel project."
      );
      return res.status(503).json({
        ok: false, error: "admin_allowlist_unconfigured",
        message: "Admin access is not configured on this deployment.",
      });
    }

    /* TENANT SCOPE — the single source of truth for data isolation.
         scope null     → super-admin: no filter, sees every store.
         scope "<name>" → merchant: every read AND the wipe is restricted to it.
       Derived from the VERIFIED email only, by resolveScope() in
       lib/store-scope.js. Deliberately never read from the body, query or a
       header, so there is no input a merchant could supply to widen it. */
    let person = null;
    if (!ADMIN_EMAILS.includes(email)) {
      try { person = appSupabase ? await people.find(email) : null; }
      catch (err) {
        console.error("[admin-auth] the people list could not be read:", err?.message);
        return res.status(503).json({ ok: false, error: "unavailable", message: "הבדיקה של ההרשאות לא הצליחה. אפשר לנסות שוב." });
      }
    }
    /* The people list decides alone for whoever is on it: pausing someone there must also end an
       older STORE_ACCESS entry. */
    const { allowed, scope } = person ? { allowed: person.active, scope: person.store }
      : resolveScope(email, { adminEmails: ADMIN_EMAILS, storeAccess: STORE_ACCESS });
    if (!allowed) {
      console.warn(`[admin-auth] blocked non-admin login: "${email}"`);
      await people.blocked(req, email);
      return res.status(403).json({ ok: false, error: "forbidden", message: "Not an admin account." });
    }

    if (secondCheck && !secondFactor.proven(req, user, token)) {
      return res.status(403).json({ ok: false, error: "second_factor", message: "צריך לאמת עם פנים או טביעת אצבע." });
    }
    req.adminUser = user;
    req.adminToken = token;
    req.adminEmail = email;
    req.storeScope = scope;
    if (!ADMIN_EMAILS.includes(email)) req.person = person || { email, name: email, kind: "brand", access: [], store: scope, active: true };
    if (scope) console.log(`[admin-auth] "${email}" scoped to store "${scope}"`);
    next();
  } catch (err) {
    console.error("[admin-auth] getUser failed:", err?.message);
    return res.status(401).json({ ok: false, error: "unauthorized", message: "Auth check failed." });
  }
}

/* Gate for routes that are PEAR-internal rather than merchant-facing. Runs after
   requireAdminAuth, which has already set req.storeScope — a non-null scope means
   a merchant, and a merchant has no business reading our env wiring or writing to
   PEAR's own analytics sheet. Deliberately separate from requireAdminAuth so the
   distinction is visible at the route table rather than buried in a handler. */
function requireSuperAdmin(req, res, next) {
  if (req.person || req.storeScope) return refuseRoom(req, res);
  next();
}
function refuseRoom(req, res) {
  console.warn(`[admin-auth] "${req.adminEmail}" has no access to ${req.path}`);
  return res.status(403).json({ ok: false, error: "forbidden", message: "אין לחשבון הזה גישה לעמדה הזאת." });
}
/* One room of the admin, for whoever it was ticked for. */
const requireRoom = (room) => (req, res, next) => mayOpen(req, room) ? next() : refuseRoom(req, res);
/* The measurements: the owners, a brand's own person (already pinned to their store), or a teammate with that room. */
const requireData = (req, res, next) => (req.person?.kind === "brand" && req.storeScope) || mayOpen(req, "analytics") ? next() : refuseRoom(req, res);
/* A teammate of any room: their own page and home. */
const requireTeam = (req, res, next) => !req.person || req.person.kind === "team" ? next() : refuseRoom(req, res);

/* storeScope: null = super-admin (every store), string = that store only.
   The filter is applied HERE, in the query, rather than by discarding rows after
   the fetch — a merchant's rows never leave the database, so a bug downstream
   cannot leak what was never loaded. See supabase_setup_v8.sql for the column
   and the (store_name, created_at DESC) index this query is shaped around. */
async function readSessionLogs(storeScope = null) {
  let q = appSupabase
    .from("sessions")
    .select("*")
    .order("created_at", { ascending: false });
  if (storeScope) q = q.eq("store_name", storeScope);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data || [];
}

/* Survives the window between deploying this code and applying
   supabase_setup_v8.sql. Vercel redeploys on push, but the migration is run by
   hand in the SQL editor, so for some interval the running code knows about
   store_name and the database does not. Without this fallback EVERY try-on in
   that window is rejected with 42703 and lost for good.

   Two different errors mean "no such column", depending on which layer catches
   it, and BOTH are checked because the usual one is not the obvious one:
     PGRST204 — PostgREST rejects the write against its cached schema before the
                statement ever reaches Postgres. This is what actually happens
                here ("Could not find the 'store_name' column of 'sessions' in
                the schema cache"), verified against the live project.
     42703    — Postgres undefined_column, if the cache is warm but the column is
                not there (e.g. a rolled-back migration).
   On those errors — and only those — the row is retried without store_name, so
   it still lands; once the migration is in, the first insert succeeds and the
   fallback never runs again. Any other error propagates untouched. */
async function saveSessionLog(entry) {
  const { error } = await appSupabase.from("sessions").insert([entry]);
  if (!error) return null;

  if ((error.code === "PGRST204" || error.code === "42703" || /gender/.test(error.message || "")) &&
      "gender" in entry && /gender/.test(error.message || "")) {
    console.warn("[sessions] sessions.gender is missing — saving this row without it. Apply supabase_setup_v10.sql.");
    const { gender, ...withoutGender } = entry;
    return saveSessionLog(withoutGender);
  }

  const missingColumn =
    error.code === "PGRST204" ||
    error.code === "42703" ||
    /store_name/.test(error.message || "");
  if (missingColumn && "store_name" in entry) {
    console.warn(
      "[sessions] sessions.store_name is missing — saving this row untagged. " +
      "Apply supabase_setup_v8.sql; until then these rows cannot be attributed to a store."
    );
    const { store_name, ...withoutStore } = entry;
    const retry = await appSupabase.from("sessions").insert([withoutStore]);
    if (retry.error) throw new Error(retry.error.message);
    return null;
  }

  throw new Error(error.message);
}

/* DESTRUCTIVE, and the most dangerous place for the tenant scope to be missing:
   unscoped, a single merchant pressing "clear" would wipe every OTHER merchant's
   history too. A scoped caller deletes only their own store's rows; only a
   super-admin (storeScope null) can empty the whole table. */
async function clearSessionLogs(storeScope = null) {
  // Supabase requires a filter for safety; `not is null` on id covers all rows
  // (id is a UUID here, so the old `neq("id", 0)` cannot be used as a catch-all).
  let q = appSupabase.from("sessions").delete();
  q = storeScope ? q.eq("store_name", storeScope) : q.not("id", "is", null);
  const { error } = await q;
  if (error) throw new Error(error.message);
}

/* ═══════════════════════════════════════════════════════════════════════════
   USER IDENTITY - first-time visitors enter name + email once; the browser is
   then remembered via a client-generated device_id (localStorage 'pear_device_id').
   On return visits the client looks the user up by device_id and skips the form,
   so new measurements just attach to the existing profile via sessions.user_id.
   ══════════════════════════════════════════════════════════════════════════ */
/* device_id is NOT unique (a shared/QA browser can legitimately attach to several
   different email-identified profiles over its lifetime - see V3 migration), so
   this can no longer assume a single row. Used by GET/PATCH /api/users/:deviceId
   for returning-device auto-login and the measurements refresh - never by
   createUser's identification logic, which must go by email alone. Returns the
   most recently touched row, an accepted tradeoff for the auto-login convenience
   (see fitting-room/app.js setupIdentityGate comment). */
async function findUserByDeviceId(deviceId) {
  const { data, error } = await appSupabase
    .from("users")
    .select("*")
    .eq("device_id", deviceId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

/* Email is the human-facing UNIQUE identity (a person keeps their address across
   browsers/devices) - enforced both here in application logic AND by a UNIQUE
   index in the database (see supabase_setup_v6.sql). We store and compare it
   normalized to trimmed lowercase so "Dana@Example.com" and "dana@example.com "
   both resolve to the same user. */
function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

async function findUserByEmail(email) {
  const norm = normalizeEmail(email);
  if (!norm) return null;
  // .limit(1) BEFORE reading a single row: if pre-existing legacy rows (from
  // before email became the identity key) normalize to the same address, a bare
  // .maybeSingle() throws "multiple rows returned" and every lookup for that
  // email 500s - masquerading as "the whole feature doesn't work." Taking the
  // most recent of any duplicates keeps this working even before that legacy
  // data is cleaned up.
  const { data, error } = await appSupabase
    .from("users")
    .select("*")
    .eq("email", norm)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data || null;
}

/* Shape a user row for the client. NOTE: this used to strip email as PII (an
   unauthenticated endpoint never returned it). The returning-user profile panel
   now needs to display email, so it's included - device_id is an unguessable
   client-generated UUID that already proves "this is the browser that
   registered", a comparable trust level to what already gates the account.
   height/weight live directly on `users` now (see supabase_setup_v7.sql) -
   the single source of truth for "this person's current measurements";
   `sessions` stays the append-only try-on log. */
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, email: u.email,
    height: u.height, weight: u.weight, gender: u.gender ?? null,
    created_at: u.created_at,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   EMAIL OTP VERIFICATION - first-time visitors (no remembered device_id) must
   verify their email with a 6-digit code before their user row is created.
   Codes live in memory only (otpStore) - reset on server restart is an
   accepted tradeoff (see fitting-room/app.js verifyOtp/resendOtp). Sending
   goes through Resend (RESEND_API_KEY); returning visitors never hit this. */
const otpStore = new Map();      // normalized email -> { code, expires }
const otpAttempts = new Map();   // normalized email -> { count, windowStart }
const OTP_TTL_MS = 60_000;
const OTP_MAX_PER_HOUR = 3;

function otpRateLimited(email) {
  const now = Date.now();
  const rec = otpAttempts.get(email);
  if (!rec || now - rec.windowStart > 3_600_000) {
    otpAttempts.set(email, { count: 1, windowStart: now });
    return false;
  }
  if (rec.count >= OTP_MAX_PER_HOUR) return true;
  rec.count += 1;
  return false;
}

app.post("/api/send-otp", userLimiter, async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const name  = String(req.body?.name || "").trim().slice(0, 80);
  if (!email || !name) {
    return res.status(400).json({ ok: false, error: "missing_fields", message: "email and name are required." });
  }
  if (otpRateLimited(email)) {
    return res.status(429).json({ ok: false, error: "rate_limited", message: "יותר מדי בקשות נסה שוב בעוד שעה." });
  }

  const code = Math.floor(100000 + Math.random() * 900000);
  otpStore.set(email, { code, expires: Date.now() + OTP_TTL_MS });

  try {
    if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY not configured");
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "PEAR Virtual Try-On <onboarding@resend.dev>",
        to: email,
        subject: `קוד האימות שלך: ${code}`,
        html: `
          <div dir="rtl" style="font-family:sans-serif;max-width:400px;margin:0 auto;padding:32px;">
            <h2 style="color:#000;">PEAR Virtual Try-On</h2>
            <p>הקוד שלך להתחברות:</p>
            <div style="background:#f4f4f4;border-radius:8px;padding:24px;text-align:center;font-size:32px;font-weight:700;letter-spacing:8px;color:#000;">
              ${code}
            </div>
            <p style="color:#999;font-size:13px;margin-top:24px;">הקוד תקף לדקה אחת.</p>
          </div>
        `,
      }),
    });
    if (!resp.ok) {
      const text = await resp.text();
      console.error(`[send-otp] Resend ${resp.status}: ${text}`);
      throw new Error(`Resend ${resp.status}`);
    }
    console.log(`[send-otp] code sent to ${email}`);
    res.json({ ok: true });
  } catch (err) {
    console.error("[send-otp] failed:", err?.message || err);
    res.status(502).json({ ok: false, error: "send_failed", message: err?.message || "Could not send verification email." });
  }
});

app.post("/api/verify-otp", userLimiter, (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const code  = String(req.body?.code || "").trim();
  const rec   = otpStore.get(email);

  if (!rec || Date.now() > rec.expires) {
    otpStore.delete(email);
    return res.json({ ok: false, error: "expired" });
  }
  if (String(rec.code) !== code) {
    return res.json({ ok: false, error: "invalid" });
  }
  otpStore.delete(email);
  res.json({ ok: true });
});

/* POST /api/users - identify (or create) a user by EMAIL. Email is the ONLY
   lookup key here - device_id is never consulted for identification, it is
   purely an audit field written/refreshed on the matched row. This is
   deliberate: an earlier version checked device_id FIRST ("known browser →
   return its profile"), which meant typing a different name/email into the
   identity form on a browser that had registered before silently returned the
   PREVIOUS visitor's real saved profile instead of respecting what was typed.
   See supabase_setup_v6.sql for the matching schema change (email UNIQUE,
   device_id no longer unique). Returns { ok, user, ...measurements }. */
async function createUser(req, res) {
  if (storageUnavailable(res)) return;
  const b = req.body || {};
  const str = (v, max = 80) => (v == null ? "" : String(v).trim().slice(0, max));
  const deviceId = str(b.deviceId, 64);
  const name     = str(b.name, 80);
  const email    = normalizeEmail(str(b.email, 254));

  if (!deviceId || !name || !email) {
    return res.status(400).json({
      error: "missing_fields",
      message: "deviceId, name and email are all required.",
    });
  }

  const sameName = (a, c) =>
    String(a || "").trim().toLowerCase() === String(c || "").trim().toLowerCase();

  // Same person, matching name → re-link this device to their profile (an audit
  // update only - never used for lookup) and hand back their saved measurements.
  // Different name on the same email → BLOCK; that email is taken. Shared by both
  // the normal path and the insert-race fallback below.
  const respondForExistingEmail = async (row) => {
    if (sameName(row.name, name)) {
      await appSupabase.from("users").update({ device_id: deviceId }).eq("id", row.id);
      console.log(`[users] name+email match → auto-login user ${row.id}, relinked device "${deviceId}"`);
      return {
        status: 200,
        body: { ok: true, user: publicUser({ ...row, device_id: deviceId }), existed: true, matched: "email" },
      };
    }
    console.warn(`[users] email already registered to a different name → blocked`);
    return {
      status: 409,
      body: { ok: false, error: "email_taken", message: "This email address is already registered to another user." },
    };
  };

  try {
    const byEmail = await findUserByEmail(email);
    if (byEmail) {
      const { status, body } = await respondForExistingEmail(byEmail);
      return res.status(status).json(body);
    }

    const { data, error } = await appSupabase
      .from("users")
      .insert([{ device_id: deviceId, name, email }])
      .select()
      .single();

    if (error) {
      // Race: another request registered the SAME EMAIL between our check and this
      // insert (email now has a UNIQUE index - see supabase_setup_v6.sql). Re-run
      // the same email-match/block decision against the row that won the race.
      const raced = await findUserByEmail(email);
      if (raced) {
        const { status, body } = await respondForExistingEmail(raced);
        return res.status(status).json(body);
      }
      throw new Error(error.message);
    }

    console.log(`[users] created user ${data.id} (email-unique, device "${deviceId}")`);
    res.json({ ok: true, user: publicUser(data), existed: false });
  } catch (err) {
    console.error("[users] create failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

/* GET /api/users/:deviceId - return the user for this device_id, or 404. */
async function getUserByDevice(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  const deviceId = String(req.params.deviceId || "").trim();
  if (!deviceId) return res.status(400).json({ error: "missing_device_id" });
  try {
    const user = await findUserByDeviceId(deviceId);
    if (!user) return res.status(404).json({ ok: false, error: "not_found" });
    res.json({ ok: true, user: publicUser(user) });
  } catch (err) {
    console.error("[users] lookup failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

/* PATCH /api/users/:deviceId - update this device's user row with a fresh
   height/weight (the monthly returning-user measurements refresh). Same
   sane-range bounds as the client's isSaneProfile()/calculateSize() gate, so
   the server never persists a value the form itself would reject. */
async function updateUserMeasurements(req, res) {
  if (storageUnavailable(res)) return;
  const deviceId = String(req.params.deviceId || "").trim();
  if (!deviceId) return res.status(400).json({ error: "missing_device_id" });

  const height = Number(req.body?.height);
  const weight = Number(req.body?.weight);
  const sane = Number.isFinite(height) && Number.isFinite(weight) &&
    height >= 130 && height <= 240 && weight >= 35 && weight <= 220;
  if (!sane) {
    return res.status(400).json({ ok: false, error: "invalid_measurements" });
  }

  try {
    const user = await findUserByDeviceId(deviceId);
    if (!user) return res.status(404).json({ ok: false, error: "not_found" });

    const patch = { height, weight };
    const gender = normalizeGender(req.body?.gender);
    if (gender) patch.gender = gender;
    let { error } = await appSupabase.from("users").update(patch).eq("id", user.id);
    if (error && "gender" in patch && /gender/.test(error.message || "")) {
      console.warn("[users] users.gender is missing — saving measurements without it. Apply supabase_setup_v10.sql.");
      delete patch.gender;
      ({ error } = await appSupabase.from("users").update(patch).eq("id", user.id));
    }
    if (error) throw new Error(error.message);

    console.log(`[users] measurements updated for user ${user.id} (device "${deviceId}")`);
    res.json({ ok: true });
  } catch (err) {
    console.error("[users] measurements update failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

/* GET /api/admin/users - open access. Returns every user with their total
   measurement (session) count, newest user first. */
async function getUsersWithCounts(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    // `users` has no store_name of its own — a shopper can try garments at more
    // than one merchant, so tenancy lives on the SESSION, not the person. A
    // merchant therefore sees a user only if that user has at least one session
    // in their store, and the session_count shown is the count WITHIN that store
    // (not the user's global total, which would leak rival-store activity).
    const store = effectiveStore(req.storeScope, req.query.store_name);
    const sessionQuery = appSupabase.from("sessions").select("user_id");
    const [{ data: users, error: uErr }, { data: rows, error: sErr }] = await Promise.all([
      appSupabase.from("users").select("*").order("created_at", { ascending: false }),
      store ? sessionQuery.eq("store_name", store) : sessionQuery,
    ]);
    if (uErr) throw new Error(uErr.message);
    if (sErr) throw new Error(sErr.message);

    // Tally sessions per user_id in one pass.
    const counts = new Map();
    for (const r of rows || []) {
      if (!r.user_id) continue;
      counts.set(r.user_id, (counts.get(r.user_id) || 0) + 1);
    }

    const withCounts = (users || [])
      .filter((u) => !store || counts.has(u.id))
      .map((u) => ({
        /* A brand's person sees who measured, not how to reach them. */
        ...(req.storeScope ? { id: u.id, name: u.name, created_at: u.created_at } : u),
        session_count: counts.get(u.id) || 0,
      }));

    res.json({ ok: true, count: withCounts.length, users: withCounts });
  } catch (err) {
    console.error("[admin/users] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message, users: [], count: 0 });
  }
}

/* GET /api/admin/stats/averages - admin-only. Average height/weight across all
   users that have both measurements set (users.height/weight, not sessions -
   see publicUser comment: those columns are the single current-measurement
   source of truth per user). */
async function getAverageMeasurements(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    /* Scoped averages: a merchant's tile must describe THEIR shoppers, not the
       whole platform. Tenancy is on the session, so narrow to the users who have
       a session in this store first, then average those users' profiles. An
       empty id list short-circuits — `.in("id", [])` is a valid but pointless
       round-trip, and the response shape for "no data" is already defined below. */
    const store = effectiveStore(req.storeScope, req.query.store_name);
    let userIds = null;
    if (store) {
      const { data: rows, error: sErr } = await appSupabase
        .from("sessions").select("user_id").eq("store_name", store);
      if (sErr) throw new Error(sErr.message);
      userIds = [...new Set((rows || []).map((r) => r.user_id).filter(Boolean))];
      if (!userIds.length) return res.json({ avgHeight: null, avgWeight: null, count: 0 });
    }

    let q = appSupabase
      .from("users")
      .select("height, weight")
      .not("height", "is", null)
      .not("weight", "is", null);
    if (userIds) q = q.in("id", userIds);
    const { data, error } = await q;
    if (error) throw new Error(error.message);

    if (!data.length) {
      return res.json({ avgHeight: null, avgWeight: null, count: 0 });
    }

    const avgHeight = Math.round(
      data.reduce((sum, u) => sum + u.height, 0) / data.length
    );
    const avgWeight = Math.round(
      data.reduce((sum, u) => sum + u.weight, 0) / data.length
    );

    res.json({ avgHeight, avgWeight, count: data.length });
  } catch (err) {
    console.error("[admin/stats/averages] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

app.get("/api/admin/stats/averages", requireAdminAuth, requireData, getAverageMeasurements);

/* GET /api/admin/stats/distributions - admin-only. Height / weight / size
   distributions split by gender (lib/distributions.js), replacing the single
   average numbers. Heights and weights come from users (the current-measurement
   source of truth); sizes are counted per session. A session's gender falls back
   to its user's, so shoppers who answered once are counted on every try-on.
   Store scoping mirrors getAverageMeasurements: a merchant sees only the users
   who have a session in their store. */
async function fetchAllRows(build, pageSize = 1000, maxRows = 50000) {
  const out = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

async function getDistributions(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const store = effectiveStore(req.storeScope, req.query.store_name);

    /* Both selects ask for `gender`; before supabase_setup_v10.sql runs the column
       does not exist, so retry without it and report everyone as "unknown". */
    const read = async (table, cols, filter) => {
      const run = (c) => fetchAllRows(() => filter(appSupabase.from(table).select(c)));
      try { return await run(cols); }
      catch (err) {
        if (!/gender/.test(err?.message || "")) throw err;
        return run(cols.replace(/,?\s*gender/, ""));
      }
    };

    const sessions = await read("sessions", "user_id, size, gender, garment_name, created_at",
      (q) => (store ? q.eq("store_name", store) : q).order("created_at", { ascending: false }));
    let users = await read("users", "id, height, weight, gender", (q) => q.order("created_at", { ascending: false }));

    if (store) {
      const ids = new Set(sessions.map((s) => s.user_id).filter(Boolean));
      users = users.filter((u) => ids.has(u.id));
    }
    const genderOf = new Map(users.map((u) => [u.id, u.gender]));
    const sessionsWithGender = sessions.map((s) => ({
      size: s.size,
      garment_name: s.garment_name,
      created_at: s.created_at,
      gender: s.gender || genderOf.get(s.user_id) || null,
    }));

    res.json({ ok: true, ...buildDistributions({ users, sessions: sessionsWithGender }) });
  } catch (err) {
    console.error("[admin/stats/distributions] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

app.get("/api/admin/stats/distributions", requireAdminAuth, requireData, getDistributions);

/* ── Size hesitation - GET /api/admin/size-hesitation (2026-11-25) ───────────────
   Which sizes shoppers switch between in the fitting room and which they end on.
   Rows come from `room_events` (supabase_setup_v9.sql), written by the room through
   Pear's POST /api/room-event; lib/size-hesitation.js does the counting. The rows
   carry the store's HOST, so the store is derived with the same STORE_DOMAINS map
   ingest uses (deriveStoreName) and the merchant scope is applied after it. A table
   not created yet answers an empty summary with `missingTable`, never a 500 - the
   dashboard says the migration is pending instead of showing an error. */
const ROOM_EVENTS_READ_LIMIT = 20000;
const ROOM_EVENT_TYPES = ["size_pick", "cart_add", "cart_open"];
function roomEventStore(row) {
  const host = row && row.store_host;
  return host ? deriveStoreName({ garmentUrl: "https://" + host + "/" }, STORE_DOMAINS) : "unassigned";
}
/* The scoped read both admin sections use. Returns { rows } or { missingTable: true }
   (the migration not run yet). Each row gets `store_name` derived from its host. */
async function readRoomEvents(req, types) {
  const store = effectiveStore(req.storeScope, req.query.store_name);
  const { data, error } = await appSupabase
    .from("room_events")
    .select("created_at,event_type,session_id,store_host,garment_id,garment_name,size,from_size,rec_size,data")
    .in("event_type", types)
    .order("created_at", { ascending: false })
    .limit(ROOM_EVENTS_READ_LIMIT);
  if (error) {
    if (/room_events/.test(error.message || "") || error.code === "42P01" || error.code === "PGRST205") {
      return { rows: [], missingTable: true };
    }
    throw new Error(error.message);
  }
  const rows = (data || []).map((r) => ({ ...r, store_name: roomEventStore(r) }));
  return { rows: store ? rows.filter((r) => r.store_name === store) : rows, missingTable: false };
}
/* GET /api/admin/room-events?type=cart_add,cart_open - the raw scoped rows, newest
   first, for any admin section that counts room actions (the cart section). */
app.get("/api/admin/room-events", requireAdminAuth, requireData, async (req, res) => {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const asked = typeof req.query.type === "string" ? req.query.type.split(",").map((t) => t.trim()) : [];
    const types = asked.filter((t) => ROOM_EVENT_TYPES.includes(t));
    const out = await readRoomEvents(req, types.length ? types : ROOM_EVENT_TYPES);
    res.json({ ok: true, missingTable: out.missingTable, count: out.rows.length, events: out.rows });
  } catch (err) {
    console.error("[admin/room-events] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
});
async function getSizeHesitation(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const out = await readRoomEvents(req, ["size_pick", "cart_add"]);
    res.json({ ok: true, missingTable: out.missingTable, ...summarizeSizeHesitation(out.rows) });
  } catch (err) {
    console.error("[admin/size-hesitation] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}
app.get("/api/admin/size-hesitation", requireAdminAuth, requireData, getSizeHesitation);

/* ── POST: save a session → appends to sessions.json ─────────────────────── */
/* Optional host→store map for tagging INCOMING sessions, e.g.
     STORE_DOMAINS=fox.co.il:FOX,adidas.co.il:adidas
   Matched on the registrable suffix, so www.fox.co.il and shop.fox.co.il both
   resolve to FOX without needing an entry each. */
const STORE_DOMAINS = parsePairs(process.env.STORE_DOMAINS);

/* Gender is optional: only 'male' / 'female' are stored, anything else is null
   ("not stated"). Kept strict so the admin distributions never see free text. */
function normalizeGender(v) {
  const g = String(v == null ? "" : v).trim().toLowerCase();
  return g === "male" || g === "female" ? g : null;
}

/* saveSession tags each new row with deriveStoreName() — explicit field, then
   garment-URL host, then 'unassigned'. The rule and its rationale live in
   lib/store-scope.js, next to the tests that pin it. */
async function saveSession(req, res) {
  if (storageUnavailable(res)) return;
  const b = req.body || {};
  const m = b.measurements || {};   // tolerate either nested {measurements} or flat fields
  const str = (v, max = 80) => (v == null ? "" : String(v).slice(0, max));
  const n   = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
  const pick = (a, c) => (a !== undefined && a !== null && a !== "" ? a : c);

  const entry = {
    session_id:    str(b.sessionId,    64) || crypto.randomUUID(),
    user_id:       b.userId || null,   // links the session to a remembered user (users.id)
    height:        n(pick(b.height,    m.height)),
    weight:        n(pick(b.weight,    m.weight)),
    chest:         n(pick(b.chest,     m.chest)),
    waist:         n(pick(b.waist,     m.waist)),
    legs:          n(pick(b.legs,      m.legs)),
    gender:        normalizeGender(pick(b.gender, m.gender)),
    size:          str(b.size,         8),
    garment_id:    str(b.garmentId,    64),
    garment_name:  str(b.garmentName,  80),
    garment_type:  str(b.garmentType,  40),
    sleeve_type:   str(b.sleeveType,   40),
    pants_fit:     str(b.pantsFit,     40),
    store_name:    deriveStoreName(b, STORE_DOMAINS),
  };

  try {
    await saveSessionLog(entry);
    console.log("[sessions] saved session → Supabase");
    res.json({ ok: true });
  } catch (err) {
    console.error("[sessions] persist failed:", err?.message);
    res.json({ ok: false, error: err?.message });
  }
}

const SESSION_FIELDS = ["id", "session_id", "created_at", "gender", "height", "weight", "chest", "waist", "legs", "size", "garment_id", "garment_name", "garment_type", "sleeve_type", "pants_fit", "store_name"];
const pickSession = (s) => Object.fromEntries(SESSION_FIELDS.filter((k) => k in s).map((k) => [k, s[k]]));   // a column added later stays inside

/* ── GET: retrieve sessions (admin-only) → reads from Supabase ───────────── */
async function getSessions(req, res) {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    // req.storeScope is set by requireAdminAuth: null for super-admins, the
    // merchant's single store otherwise. effectiveStore() lets a SUPER-ADMIN
    // narrow to one store via ?store_name=, while a merchant's scope overrides
    // the parameter entirely. Response SHAPE is unchanged either way, so the
    // dashboard renders identically — only the row set narrows.
    const store = effectiveStore(req.storeScope, req.query.store_name);
    const [rows, names] = await Promise.all([
      readSessionLogs(store),                        // newest-first from Supabase ORDER BY
      allRows(() => appSupabase.from("users").select("id,name").order("id"), 100_000)
        .then((l) => new Map(l.map((u) => [u.id, u.name])), (err) => { console.error("[admin/sessions] names:", err?.message); return new Map(); }),
    ]);
    const sessions = rows.map((s) => ({ ...(req.storeScope ? pickSession(s) : s), user_name: names.get(s.user_id) || null }));
    console.log(
      `[admin/sessions] Supabase → ${sessions.length} session(s) found` +
      (store ? ` (store "${store}")` : " (all stores)")
    );
    res.json({ ok: true, count: sessions.length, sessions });
  } catch (err) {
    console.error("[admin/sessions] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message, sessions: [], count: 0 });
  }
}

/* DELETE: wipe all sessions (admin-only). */
async function clearSessions(req, res) {
  if (storageUnavailable(res)) return;
  try {
    // A super-admin who has filtered the dashboard to one store clears only that
    // store; "All Stores" still wipes everything. A merchant is pinned to their
    // own store regardless of what they send.
    const store = effectiveStore(req.storeScope, req.query.store_name);
    await clearSessionLogs(store);
    console.log(
      `[sessions] cleared ${store ? `store "${store}"` : "ALL stores"}` +
      ` → Supabase (by admin: ${req.adminEmail || "unknown"})`
    );
    res.json({ ok: true });
  } catch (err) {
    console.error("[sessions] clear failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message });
  }
}

/* Canonical routes the dashboard uses. POST (fitting-room ingest) is open but rate
   limited; GET and DELETE are admin-only and require a valid Supabase Auth token. */
app.post("/api/sessions", sessionLimiter, saveSession);
app.get("/api/sessions", requireAdminAuth, requireData, getSessions);
app.delete("/api/sessions", requireAdminAuth, requireSuperAdmin, clearSessions);

/* Back-compat aliases (older clients / earlier code paths).
   SECURITY: these MUST carry the same guards as the canonical routes above - the
   GET/DELETE aliases previously had NO auth, which fully bypassed the admin gate
   (unauthenticated read of all data + wipe of the entire table). */
app.post("/api/session-log",      sessionLimiter, saveSession);
app.get("/api/admin/sessions",    requireAdminAuth, requireData, getSessions);
app.delete("/api/admin/sessions", requireAdminAuth, requireSuperAdmin, clearSessions);

/* User identity routes (returning-visitor recognition). POST is rate limited; the
   public GET returns non-PII fields only; the admin list is auth-gated. */
app.post("/api/users",            userLimiter, createUser);
app.get("/api/users/:deviceId",   getUserByDevice);
app.patch("/api/users/:deviceId", userLimiter, updateUserMeasurements);
app.get("/api/admin/users",       requireAdminAuth, requireData, getUsersWithCounts);

/* GET /api/admin/stores — the store list behind the dashboard's store selector.

   SUPER-ADMIN ONLY, deliberately. A merchant has exactly one store and is never
   offered the selector, so handing them the roster of every OTHER merchant on
   the platform would leak the customer list for no functional gain.

   Derived from the data (DISTINCT store_name in `sessions`), not from
   STORE_ACCESS, so a store that has try-ons but no merchant login yet — which is
   every store today — is still selectable. Counts ride along so the UI can show
   them without a second round-trip. */
app.get("/api/admin/stores", requireAdminAuth, requireRoom("analytics"), async (_req, res) => {
  if (storageUnavailable(res)) return;
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    // Supabase has no DISTINCT helper on the REST client, so tally in one pass
    // over a single narrow column. At current volume (hundreds of rows) this is
    // far cheaper than the round-trips a per-store count query would cost.
    const { data, error } = await appSupabase.from("sessions").select("store_name");
    if (error) throw new Error(error.message);

    const counts = new Map();
    for (const r of data || []) {
      if (!r.store_name) continue;
      counts.set(r.store_name, (counts.get(r.store_name) || 0) + 1);
    }
    // A brand's store is listed before its first session. A failed brand read only leaves it out.
    const { data: brandRows } = await appSupabase.from("brands").select("name,store_name");
    for (const b of brandRows || []) {
      const name = b.store_name || b.name;
      if (name && !counts.has(name)) counts.set(name, 0);
    }
    const stores = [...counts.entries()]
      .map(([store_name, count]) => ({ store_name, count }))
      .sort((a, b) => b.count - a.count || a.store_name.localeCompare(b.store_name));

    // total is the SUM of the per-store counts, not the raw row count, so the
    // "All Stores (N)" label can never disagree with the options beneath it.
    // They are equal while store_name is NOT NULL; deriving it keeps them equal
    // if that ever stops being true.
    const total = stores.reduce((n, s) => n + s.count, 0);
    res.json({ ok: true, count: stores.length, total, stores });
  } catch (err) {
    console.error("[admin/stores] read failed:", err?.message);
    res.status(500).json({ ok: false, error: err?.message, stores: [], count: 0 });
  }
});

/* Brands: each store's key, allowed domains, on/off, monthly limit and usage (lib/brands.js).
   Super-admin only - a merchant must never read another store's key or lift their own limit. */
const brandsReady = (_req, res, next) => { if (!storageUnavailable(res)) next(); };
const brandAdmin = createBrandHandlers({ getClient: () => appSupabase });
app.get("/api/admin/brands", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.list);
app.post("/api/admin/brands", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.create);
app.post("/api/admin/brands/:id", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.update);
app.post("/api/admin/brands/:id/detect-color", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.detectColor);
/* The one way a key leaves the server: each opening carries its own passkey check. */
app.post("/api/admin/brands/:id/key", requireAdminAuth, requireSuperAdmin, brandsReady, rateLimit({ windowMs: 60_000, max: 20 }), secondFactor.confirm, brandAdmin.reveal);
app.post("/api/admin/brands/:id/rotate-key", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.rotate);
app.post("/api/admin/brands/:id/delete", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.remove);
app.get("/api/admin/brands/:id/usage", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.usage);
app.get("/api/admin/brands/:id/stats", requireAdminAuth, requireSuperAdmin, brandsReady, brandAdmin.stats);

/* Outreach and meetings (lib/outreach.js, lib/meetings.js, lib/google.js). Owners and whoever the room was ticked for, except:
   the agents' ingest (shared secret), the hourly refresh cron (CRON_SECRET), and Google's redirect
   back (a signed state that only a super-admin's "connect" could have produced). */
const superAdmin = [requireAdminAuth, requireSuperAdmin, brandsReady];
const room = (name) => [requireAdminAuth, requireRoom(name), brandsReady];
const team = [requireAdminAuth, requireTeam, brandsReady];
const push = createPush({ getClient: () => appSupabase, owners: ADMIN_EMAILS, find: people.find });
app.get("/api/admin/push", team, push.show);
app.post("/api/admin/push", team, push.save);
app.post("/api/admin/push/off", team, push.forget);
app.post("/api/admin/push/test", inviteLimiter, team, push.test);
const outreach = createOutreachHandlers({ getClient: () => appSupabase });
app.post("/api/admin/outreach/ingest", ingestLimiter, outreach.ingestAuth, brandsReady, outreach.ingest);
/* Hourly. The notifications go first and on their own: neither job can stop the other. */
app.get("/api/admin/outreach/refresh/cron", outreach.cronAuth, brandsReady, async (_req, _res, next) => {
  try { console.log("[push] tick:", (await push.tick()).sent, "sent"); } catch (err) { if (!err?.missingTable) console.error("[push] tick:", err?.message); }
  next();
}, outreach.refresh);
app.post("/api/admin/outreach/refresh", room("outreach"), outreach.refresh);
app.get("/api/admin/outreach", room("outreach"), outreach.list);

const google = createGoogle({ getClient: () => appSupabase });
const meetings = createMeetingHandlers({ getClient: () => appSupabase, google,
  notify: async (_meeting, by, message) => push.notify([...ADMIN_EMAILS, ...(await people.team("meetings").catch(() => [])).map((p) => p.email)].filter((e) => e.toLowerCase() !== by.toLowerCase()), "meetings", "meetings", message) });
app.get("/api/admin/meetings", room("meetings"), meetings.list);
app.post("/api/admin/meetings", room("meetings"), meetings.save);
app.post("/api/admin/meetings/prepare", inviteLimiter, room("meetings"), meetings.prepare);
app.post("/api/admin/meetings/:id", room("meetings"), meetings.save);
app.post("/api/admin/meetings/:id/send", room("meetings"), meetings.send);
app.post("/api/admin/meetings/:id/notes", room("meetings"), meetings.notes);
app.post("/api/admin/meetings/:id/prep", inviteLimiter, room("meetings"), meetings.prep);
app.post("/api/admin/meetings/:id/delete", room("meetings"), meetings.remove);

/* Who else may enter, and what they see (lib/people.js). Owners only. */
app.get("/api/admin/people", superAdmin, people.list);
app.post("/api/admin/people", superAdmin, people.add);
app.post("/api/admin/people/save", superAdmin, people.save);
app.post("/api/admin/people/delete", superAdmin, people.remove);

/* The personal page (lib/profile.js): each admin reads and writes only their own. */
const profile = createProfileHandlers({ getClient: () => appSupabase, google });
app.get("/api/admin/profile", team, profile.show);
app.post("/api/admin/profile", team, profile.save);
app.post("/api/admin/google/connect", team, profile.googleConnect);
app.post("/api/admin/google/disconnect", team, profile.googleDisconnect);
app.get("/api/admin/google/callback", authLimiter, brandsReady, profile.googleCallback);

/* Tasks and the personal home page (lib/tasks.js). Someone who is not an owner gets only their own tasks. */
const tasks = createTaskHandlers({ getClient: () => appSupabase, adminEmails: ADMIN_EMAILS, team: () => people.team("tasks"), notify: push.notify,
  sync: createChannelTasks({ getClient: () => appSupabase }).sync });          // the PEAR channels' own tasks
/* The Claude connector: the same tasks as three tools at /mcp (lib/connector.js). Only an owner can connect it. */
mountConnector(app, {
  oauth: createOAuth({ getAuth: () => authSupabase, secret: process.env.SUPABASE_SERVICE_ROLE_KEY, adminEmails: ADMIN_EMAILS }),
  mcp: createMcp({ getClient: () => appSupabase }),
  auth: [requireAdminAuth, requireSuperAdmin], limiter: rateLimit({ windowMs: 60_000, max: 30 }),
  page: path.join(__dirname, "oauth.html"),
});
app.get("/api/admin/home", team, tasks.home);
app.get("/api/admin/home/insights", room("analytics"), tasks.insights);
app.post("/api/admin/home/name", team, tasks.rename);
app.get("/api/admin/tasks", room("tasks"), tasks.list);
app.post("/api/admin/tasks", room("tasks"), tasks.save);
app.post("/api/admin/tasks/:id", room("tasks"), tasks.save);
app.post("/api/admin/tasks/:id/delete", room("tasks"), tasks.remove);
app.post("/api/admin/tasks/:id/take", room("tasks"), tasks.take);
app.get("/api/admin/tasks/:id/notes", room("tasks"), tasks.notes);
app.post("/api/admin/tasks/:id/notes", room("tasks"), tasks.addNote);
app.get("/api/admin/tasks/notes/:id/image", room("tasks"), tasks.image);
app.post("/api/admin/tasks/notes/:id/delete", room("tasks"), tasks.removeNote);

/* iPhone widgets (lib/widget.js). A phone is connected from the personal page, with a passkey check of its own;
   /api/widget is then opened by that phone's token alone, never by an admin session. */
const widgetCode = crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "pear-widget-ios.js"))).digest("hex").slice(0, 16);
const widget = createWidget({ getClient: () => appSupabase, owners: ADMIN_EMAILS, find: people.find, myTasks: tasks.mine, code: widgetCode });
app.get("/api/admin/widget", team, widget.show);
app.post("/api/admin/widget", team, rateLimit({ windowMs: 60_000, max: 20 }), secondFactor.confirm, widget.connect);
app.post("/api/admin/widget/off", team, widget.disconnect);
app.post("/api/admin/widget/opened", team, widget.opened);
const phone = [rateLimit({ windowMs: 60_000, max: 60 }), brandsReady, thenNext(widget.auth)];
app.post("/api/widget/pair", rateLimit({ windowMs: 15 * 60_000, max: 20 }), brandsReady, widget.pair);
app.get("/api/widget", phone, widget.data);
app.post("/api/widget/open", phone, widget.open);
app.post("/api/widget/task/:id", phone, thenNext(widget.onlyStatus), tasks.save);

/* Authorization probe for the login screen. Sign-in itself is now plain
   Supabase signInWithPassword() straight from the browser — authentication no
   longer passes through this server at all. That only proves WHO someone is;
   this endpoint answers whether that identity is allowed in, using the same
   requireAdminAuth allowlist every data route uses. The client calls it right
   after sign-in and signs back out on 401/403/503, so a valid non-admin Supabase
   account gets a clear refusal instead of an empty, silently-failing dashboard.

   Replaces POST /api/admin/check-auth, which compared a plaintext password
   against ADMIN_PASSWORDS. That env var is no longer read anywhere: the password
   now lives in Supabase Auth, where it is hashed, and is what the
   forgot-password flow resets. ADMIN_PASSWORDS can be removed from .env and from
   the Vercel project.

   Returns only the caller's own verified email — nothing they did not present. */
const passkeyLimiter = rateLimit({ windowMs: 60_000, max: 30 });
for (const [route, handler] of Object.entries({
  state: secondFactor.state, options: secondFactor.options, verify: secondFactor.verify, code: secondFactor.sendCode,
  "enroll/options": secondFactor.enrollOptions, enroll: secondFactor.enroll, devices: secondFactor.devices, remove: secondFactor.remove, reset: secondFactor.reset,
})) app.post(`/api/admin/passkey/${route}`, passkeyLimiter, requirePassword, handler);

app.get("/api/admin/whoami", authLimiter, requireAdminAuth, (req, res) => {
  // `store` is additive: null for a super-admin, the store name for a merchant.
  // The existing dashboard ignores unknown fields, so this changes no rendering —
  // it exists so the scope is checkable without reading server logs.
  const p = req.person;
  res.json({ ok: true, email: req.adminEmail, store: req.storeScope ?? null, kind: p ? p.kind : "owner", access: p ? p.access : null });
});

/* GET /api/admin/diagnostics — what THIS running process actually sees.

   Exists because "the variable is set in the dashboard" and "the running
   function can read it" are different claims, and the gap between them (added
   after the last deploy, added to a different Vercel project, a typo in the
   name, wrong environment scope) is invisible from the outside: every one of
   them produces the same empty dashboard.

   Reports presence, not values. Project refs come from the URL, which is not
   secret and already ships in the browser bundle. Key roles come from the
   public claims of the API key. No key material is ever returned, and the whole
   endpoint sits behind requireAdminAuth. */
app.get("/api/admin/diagnostics", authLimiter, requireAdminAuth, requireSuperAdmin, (_req, res) => {
  const refFromUrl = (u) => (String(u || "").match(/^https:\/\/([^.]+)\./) || [])[1] || null;
  const claim = (k, field) => {
    try {
      return JSON.parse(Buffer.from(
        String(k).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64"
      ).toString("utf8"))[field] || null;
    } catch { return null; }
  };
  const describe = (urlVar, keyVar, client) => {
    const url = process.env[urlVar];
    const key = process.env[keyVar];
    return {
      [urlVar]: { present: Boolean(url), projectRef: refFromUrl(url) },
      [keyVar]: { present: Boolean(key), role: key ? claim(key, "role") : null,
                  projectRef: key ? claim(key, "ref") : null },
      clientInitialized: Boolean(client),
    };
  };

  res.set("Cache-Control", "no-store");
  res.json({
    ok: true,
    authProject: describe("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", authSupabase),
    appProject:  describe("APP_SUPABASE_URL", "APP_SUPABASE_SERVICE_ROLE_KEY", appSupabase),
    adminEmailsCount: ADMIN_EMAILS.length,
    // Tenancy wiring. Counts and store NAMES only — store names are not secret
    // (they are the merchant's own brand) but the merchant EMAILS are PII, so
    // they are deliberately not listed here.
    tenancy: {
      superAdmins:    ADMIN_EMAILS.length,
      scopedAccounts: STORE_ACCESS.size,
      stores:         [...new Set(STORE_ACCESS.values())].sort(),
      storeDomainMappings: STORE_DOMAINS.size,
    },
    resendConfigured: Boolean(process.env.RESEND_API_KEY),
    // Any APP_*/SUPABASE_* names the process can see. A near-miss here (a typo,
    // or SUPABASE_ vs APP_SUPABASE_) is the usual explanation for a variable
    // that is "definitely set" yet reads as missing.
    supabaseEnvNamesVisible: Object.keys(process.env)
      .filter((k) => /SUPABASE/i.test(k)).sort(),
    vercelEnv: process.env.VERCEL_ENV || null,
    deploymentUrl: process.env.VERCEL_URL || null,
  });
});

/* ═══════════════════════════════════════════════════════════════════════════
   ADMIN PASSWORD RESET — server-owned 6-digit OTP, delivered via Resend.

   Three steps, three endpoints:
     POST /api/auth/request-reset    { email }                    → mails a code
     POST /api/auth/verify-otp       { email, code }              → one-time ticket
     POST /api/auth/reset-password   { email, ticket, password }  → sets password

   Why the middle step hands out a ticket instead of the final call replaying the
   code: the OTP is consumed the instant it verifies, so a code that has been
   presented once can never be presented again. The ticket that replaces it is
   single-use, bound to the address it was issued for, and expires on the same
   deadline the code had.

   The code is never stored in the clear — only a SHA-256 of it — and comparison
   is timing-safe, so neither a memory dump nor response timing hands an attacker
   a shortcut past the 5-guess limit.

   State is in-memory. A redeploy or a cold Vercel container drops pending resets
   and the admin just requests a new code; that is the same tradeoff the visitor
   OTP above already makes. Durable state would need Redis and is overkill for a
   two-person allowlist.

   NOTE: the allowlist rejection below is INTENTIONALLY explicit (403 + reason),
   per the requirement for "a clear security response". That is an enumeration
   oracle: anyone can learn whether an address is an admin. Accepted here because
   the list is two addresses the operator already knows, and the clearer failure
   is worth more operationally. Answer uniformly instead if that stops being true.
   ═══════════════════════════════════════════════════════════════════════════ */
const ADMIN_OTP_TTL_MS        = 10 * 60_000;  // code lifetime
const ADMIN_TICKET_TTL_MS     = 10 * 60_000;  // post-verification window
const ADMIN_RESET_COOLDOWN_MS = 60_000;       // between requests, per address
const ADMIN_OTP_MAX_ATTEMPTS  = 5;            // wrong guesses before the code dies
const ADMIN_RESET_MAX_ENTRIES = 200;          // bound on each map
const ADMIN_PASSWORD_MIN_LEN  = 8;

const adminOtpStore      = new Map();  // email  -> { hash, expires, attempts }
const adminTicketStore   = new Map();  // ticket -> { email, expires }
const adminResetCooldown = new Map();  // email  -> timestamp of last accepted request

const sha256 = (v) => crypto.createHash("sha256").update(String(v), "utf8").digest("hex");

/* Equal-length hex digests, so a timing-safe compare is meaningful here. */
function hashesMatch(a, b) {
  const ba = Buffer.from(String(a), "utf8");
  const bb = Buffer.from(String(b), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/* Drop expired entries, then hard-cap the map so a flood of distinct addresses
   cannot grow it without bound. Maps iterate in insertion order, so the first
   key is the oldest. */
function pruneResetMap(map, max = ADMIN_RESET_MAX_ENTRIES) {
  const now = Date.now();
  for (const [k, v] of map) {
    const deadline = typeof v === "number" ? v + ADMIN_RESET_COOLDOWN_MS : v?.expires;
    if (deadline && now > deadline) map.delete(k);
  }
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/* The owners' list, or someone on the people screen whose access is on. A list that cannot be read allows nobody. */
async function isResetAllowed(email) {
  if (PASSWORD_RESET_EMAILS.includes(email)) return true;
  if (ADMIN_EMAILS.includes(email) || !appSupabase) return false;
  try { return Boolean((await people.find(email))?.active); }
  catch (err) { console.error("[admin-reset] people:", err?.message); return false; }
}

/* Shape check only. Runs before the allowlist so a malformed string is a 400
   rather than a 403 — it says nothing about membership either way. */
function validResetEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

/* Look up an Auth user by email. listUsers() is paginated and the admin API has
   no get-by-email, so scan a bounded number of pages — the admin table here is
   tiny, and the bound stops a large table turning this into a long request. */
async function findSupabaseUserByEmail(email) {
  const PER_PAGE = 200;
  const MAX_PAGES = 10;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const { data, error } = await authSupabase.auth.admin.listUsers({ page, perPage: PER_PAGE });
    if (error) throw new Error(error.message || "listUsers failed");
    const users = data?.users || [];
    const hit = users.find((u) => (u.email || "").toLowerCase() === email);
    if (hit) return hit;
    if (users.length < PER_PAGE) return null;
  }
  return null;
}

/* Same sender as the sign-in mails: the old shared address reached only the Resend account's own owner. */
const sendResetEmail = (email, code) => sendSecurityMail(email, "PEAR Admin: קוד לבחירת סיסמה", [
  "זה הקוד לבחירת סיסמה באדמין של PEAR:", { code }, `הקוד תקף ל-${Math.round(ADMIN_OTP_TTL_MS / 60_000)} דקות, לשימוש אחד.`, "לא ביקשת קוד? אפשר להתעלם. לא בוצע שינוי."]);

/* ── Step 1: request a code ───────────────────────────────────────────────── */
app.post("/api/auth/request-reset", resetLimiter, async (req, res) => {
  const email = String(req.body?.email || "").toLowerCase().trim();

  if (!validResetEmail(email)) {
    return res.status(400).json({ ok: false, error: "invalid_email", message: "כתובת אימייל לא תקינה." });
  }
  if (!(await isResetAllowed(email))) {
    console.warn("[admin-reset] blocked: address not on the reset allowlist");
    return res.status(403).json({
      ok: false,
      error: "not_authorized",
      message: "כתובת זו אינה מורשית לאיפוס סיסמה.",
    });
  }

  pruneResetMap(adminResetCooldown);
  const last = adminResetCooldown.get(email);
  if (last && Date.now() - last < ADMIN_RESET_COOLDOWN_MS) {
    const retryAfter = Math.ceil((ADMIN_RESET_COOLDOWN_MS - (Date.now() - last)) / 1000);
    return res.status(429).json({
      ok: false, error: "cooldown", retryAfter,
      message: `נא להמתין ${retryAfter} שניות לפני בקשת קוד נוסף.`,
    });
  }

  // crypto.randomInt, not Math.random: this code is a credential, and Math.random
  // is not a CSPRNG — its output is predictable from prior draws.
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

  try {
    await sendResetEmail(email, code);
  } catch (err) {
    console.error("[admin-reset] send failed:", err?.message || err);
    return res.status(502).json({
      ok: false, error: "send_failed",
      message: "שליחת הקוד נכשלה. נסה שוב מאוחר יותר.",
    });
  }

  // Recorded only after a successful send, so a provider outage does not lock the
  // admin behind a cooldown for a code that never arrived.
  adminOtpStore.set(email, { hash: sha256(code), expires: Date.now() + ADMIN_OTP_TTL_MS, attempts: 0 });
  adminResetCooldown.set(email, Date.now());
  pruneResetMap(adminOtpStore);

  console.log("[admin-reset] code sent to an allowlisted address");
  res.json({
    ok: true,
    cooldownSeconds: Math.ceil(ADMIN_RESET_COOLDOWN_MS / 1000),
    expiresInMinutes: Math.round(ADMIN_OTP_TTL_MS / 60_000),
  });
});

/* ── Step 2: verify the code, exchange it for a single-use ticket ─────────── */
app.post("/api/auth/verify-otp", resetLimiter, async (req, res) => {
  const email = String(req.body?.email || "").toLowerCase().trim();
  const code  = String(req.body?.code  || "").trim();

  if (!validResetEmail(email) || !/^\d{4,10}$/.test(code)) {
    return res.status(400).json({ ok: false, error: "invalid_input", message: "קוד לא תקין." });
  }
  if (!(await isResetAllowed(email))) {
    return res.status(403).json({ ok: false, error: "not_authorized", message: "כתובת זו אינה מורשית." });
  }

  pruneResetMap(adminOtpStore);
  const rec = adminOtpStore.get(email);
  if (!rec || Date.now() > rec.expires) {
    adminOtpStore.delete(email);
    return res.status(400).json({ ok: false, error: "expired", message: "הקוד פג תוקף. בקש קוד חדש." });
  }

  if (!hashesMatch(rec.hash, sha256(code))) {
    rec.attempts += 1;
    // Burn the code after too many wrong guesses so an attacker cannot grind the
    // 6-digit space inside the 10-minute window.
    if (rec.attempts >= ADMIN_OTP_MAX_ATTEMPTS) {
      adminOtpStore.delete(email);
      return res.status(429).json({
        ok: false, error: "too_many_attempts",
        message: "יותר מדי ניסיונות. בקש קוד חדש.",
      });
    }
    return res.status(400).json({
      ok: false, error: "invalid", message: "הקוד שגוי.",
      attemptsLeft: ADMIN_OTP_MAX_ATTEMPTS - rec.attempts,
    });
  }

  // Single use: the code dies here, whatever happens next.
  adminOtpStore.delete(email);

  const ticket = crypto.randomBytes(32).toString("hex");
  adminTicketStore.set(ticket, { email, expires: Date.now() + ADMIN_TICKET_TTL_MS });
  pruneResetMap(adminTicketStore);

  res.json({ ok: true, ticket });
});

/* ── Step 3: consume the ticket and set the new password ──────────────────── */
app.post("/api/auth/reset-password", resetLimiter, async (req, res) => {
  const email    = String(req.body?.email  || "").toLowerCase().trim();
  const ticket   = String(req.body?.ticket || "").trim();
  const password = String(req.body?.password || "");

  if (!validResetEmail(email) || !ticket) {
    return res.status(400).json({ ok: false, error: "invalid_input", message: "בקשה לא תקינה." });
  }
  if (!(await isResetAllowed(email))) {
    return res.status(403).json({ ok: false, error: "not_authorized", message: "כתובת זו אינה מורשית." });
  }

  pruneResetMap(adminTicketStore);
  const rec = adminTicketStore.get(ticket);

  // Expired: drop it on the way past, it can never be useful again.
  if (rec && Date.now() > rec.expires) {
    adminTicketStore.delete(ticket);
    return res.status(400).json({ ok: false, error: "invalid_ticket", message: "האימות פג תוקף. התחל מחדש." });
  }
  // Bound to the issuing address: a ticket minted for one admin cannot be
  // redirected at another's account. Deliberately does NOT delete on mismatch —
  // otherwise anyone holding a ticket could burn the rightful owner's reset by
  // replaying it against the wrong address. Only a correct redemption, or the
  // clock, retires a ticket.
  if (!rec || rec.email !== email) {
    return res.status(400).json({ ok: false, error: "invalid_ticket", message: "האימות פג תוקף. התחל מחדש." });
  }

  if (password.length < ADMIN_PASSWORD_MIN_LEN) {
    return res.status(400).json({
      ok: false, error: "weak_password",
      message: `הסיסמה חייבת להכיל לפחות ${ADMIN_PASSWORD_MIN_LEN} תווים.`,
    });
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return res.status(400).json({
      ok: false, error: "weak_password",
      message: "הסיסמה חייבת להכיל אותיות וספרות.",
    });
  }

  if (!authSupabase) {
    console.error("[admin-reset] auth Supabase client unavailable — set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    return res.status(503).json({
      ok: false, error: "auth_store_unavailable",
      message: "שירות האימות אינו זמין כעת.",
    });
  }

  try {
    /* The code reached this mailbox, so the address is proven: a first password also opens the account. */
    const user = await findSupabaseUserByEmail(email);
    const { error } = user ? await authSupabase.auth.admin.updateUserById(user.id, { password, email_confirm: true })
      : await authSupabase.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) {
      console.error("[admin-reset] password update failed:", error?.status || "", error?.name || "error");
      return res.status(502).json({ ok: false, error: "update_failed", message: "עדכון הסיסמה נכשל." });
    }
  } catch (err) {
    console.error("[admin-reset] password update threw:", err?.message || err);
    return res.status(502).json({ ok: false, error: "update_failed", message: "עדכון הסיסמה נכשל." });
  }

  // Ticket is single-use; drop it plus any code and cooldown still held here.
  adminTicketStore.delete(ticket);
  adminOtpStore.delete(email);
  adminResetCooldown.delete(email);

  console.log("[admin-reset] password updated for an allowlisted address");
  res.json({ ok: true });
});

/* ── In-memory image cache - avoids re-fetching the same CDN image within a warm
   Lambda container. Keyed by full URL; evicts oldest entry when the cap is hit.
   Vercel's CDN also caches the HTTP response (via Cache-Control), so Decart's
   server often hits the edge cache on repeat fetches - this cache additionally
   cuts Lambda execution time for the first in-process hit. */
const imgCache = new Map();
const IMG_CACHE_MAX = 50;

/* ── Image-proxy SSRF guard ────────────────────────────────────────────────────
   The proxy fetches an arbitrary caller-supplied URL server-side. We block
   private/internal network ranges (where SSRF is dangerous), but allow any
   public http(s) host - including plain HTTP - so widget garments from any
   store load without manual allowlist additions.
   Blocked ranges:
     • loopback:      127.0.0.0/8
     • private A:     10.0.0.0/8
     • private B:     172.16.0.0/12
     • private C:     192.168.0.0/16
     • link-local:    169.254.0.0/16  (AWS/GCP metadata endpoint)
     • IPv6 loopback: ::1
     • plain hostname: localhost, *.local, *.internal                          */
function isPrivateHost(hostname) {
  const h = (hostname || "").toLowerCase();
  if (!h) return true;

  // IPv6 loopback / link-local
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("[::1]") || h.startsWith("[fe80:")) return true;

  // Named internal hosts
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;

  // IPv4 literal check
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (a === 127)                        return true;  // loopback
    if (a === 10)                         return true;  // private A
    if (a === 172 && b >= 16 && b <= 31)  return true;  // private B
    if (a === 192 && b === 168)           return true;  // private C
    if (a === 169 && b === 254)           return true;  // link-local / metadata
    return true; // all other bare IP literals - block by default
  }

  return false;
}

/* BUG FIX: this used to hard-require HTTPS, silently 403-ing every plain-HTTP
   product image (some storefronts, e.g. older Israeli retail sites, still serve
   CDN images over http://) even though the request-validation above it already
   advertises "http(s)" and accepts both. SSRF protection is about the
   DESTINATION host (isPrivateHost, unchanged below), not the transport, so
   allowing http: here doesn't weaken it - it just stops rejecting legitimate
   public images that happen not to be TLS. */
function isProxyHostAllowed(hostname, protocol) {
  if (protocol !== "https:" && protocol !== "http:") return false;
  return !isPrivateHost(hostname);
}

/* ── Image proxy - fetches garment images server-side to sidestep CORS restrictions
   on CDN hosts (cdn.suitsupply.com, img.magnific.com, etc.) that block browser
   cross-origin fetch.  The Decart SDK calls fetch(imageUrl) internally when you
   pass a URL string to rtClient.set(), which fails for those CDNs.  By proxying
   through this endpoint the browser always makes a same-origin request, and the
   server (no CORS restriction) retrieves the image and pipes it back as a Blob.
   The client then passes the Blob directly to rtClient.set() - no CDN fetch needed.
   ─────────────────────────────────────────────────────────────────────────────── */
app.get("/api/img-proxy", proxyLimiter, async (req, res) => {
  const raw = req.query.url;
  console.log(`[img-proxy] request for url=${raw ? String(raw).slice(0, 200) : "(missing)"}`);
  if (!raw) return res.status(400).json({ error: "missing_url", message: "?url= is required" });

  let parsed;
  try {
    parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("bad protocol");
  } catch {
    console.warn(`[img-proxy] invalid url: "${raw}"`);
    return res.status(400).json({ error: "invalid_url", message: "url must be an absolute http(s) URL" });
  }

  // SSRF guard - block private/internal hosts; http(s) both allowed (see isProxyHostAllowed).
  if (!isProxyHostAllowed(parsed.hostname, parsed.protocol)) {
    console.warn(`[img-proxy] blocked disallowed host: "${parsed.hostname}" (protocol: ${parsed.protocol})`);
    return res.status(403).json({ error: "host_not_allowed", message: "This image host is not permitted." });
  }

  const cacheKey = parsed.href;
  if (imgCache.has(cacheKey)) {
    const { buffer, contentType } = imgCache.get(cacheKey);
    return res
      .set("Content-Type", contentType)
      .set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
      .set("Access-Control-Allow-Origin", "*")
      .set("X-Cache", "HIT")
      .send(buffer);
  }

  try {
    const upstream = await fetch(parsed.href, {
      headers: { "User-Agent": "PEAR-VTON-Proxy/1.0" },
    });
    if (!upstream.ok) {
      return res.status(502).json({
        error: "upstream_error",
        message: `Upstream returned HTTP ${upstream.status} for ${parsed.href}`,
      });
    }
    const contentType = upstream.headers.get("content-type") || "image/jpeg";
    const buffer = Buffer.from(await upstream.arrayBuffer());

    // Populate in-process cache (oldest-first eviction at cap).
    if (imgCache.size >= IMG_CACHE_MAX) imgCache.delete(imgCache.keys().next().value);
    imgCache.set(cacheKey, { buffer, contentType });

    res
      .set("Content-Type", contentType)
      .set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
      .set("Access-Control-Allow-Origin", "*")
      .send(buffer);
  } catch (err) {
    console.error("[img-proxy] fetch failed:", err?.message || err);
    res.status(502).json({ error: "proxy_fetch_failed", message: err?.message || String(err) });
  }
});

/* ── Garment front/back classification (Gemini + Supabase cache) ────────────────
   Classifies a garment product photo as depicting the front or back of the item.
   Backed by the garment_cache table (see supabase_setup_v5.sql) so the same CDN
   image is never re-classified - shared with scanner/scan-store.js, which writes
   to the same table during a bulk store crawl.
   Requires GEMINI_API_KEY (https://aistudio.google.com/apikey) in .env.        */
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_CLASSIFY_URL =
  `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${GEMINI_API_KEY}`;

async function fetchImageAsBase64(imageUrl) {
  const resp = await fetch(imageUrl);
  if (!resp.ok) throw new Error(`image fetch failed: HTTP ${resp.status}`);
  const contentType = resp.headers.get("content-type") || "image/jpeg";
  const buffer = Buffer.from(await resp.arrayBuffer());
  return { base64: buffer.toString("base64"), mimeType: contentType };
}

async function classifyFrontBack(imageUrl) {
  const secureUrl = imageUrl.replace(/^http:\/\//, 'https://');
  const { base64, mimeType } = await fetchImageAsBase64(secureUrl);
  const resp = await fetch(GEMINI_CLASSIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: "Is this the front or the back of the garment? Answer with exactly one word: front or back" },
          { inline_data: { mime_type: mimeType, data: base64 } },
        ],
      }],
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Gemini ${resp.status}: ${text.slice(0, 200)}`);
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const answer = text.trim().toLowerCase();
  return answer.includes("back") ? "back" : "front";
}

async function getCachedClassification(imageUrl) {
  if (!appSupabase) return null;
  const { data, error } = await appSupabase
    .from("garment_cache")
    .select("classification")
    .eq("image_url", imageUrl)
    .maybeSingle();
  if (error) { console.warn("[garment_cache] read failed:", error.message); return null; }
  return data ? data.classification : null;
}

async function saveClassification(imageUrl, classification) {
  if (!appSupabase) return;
  const { data, error } = await appSupabase
    .from("garment_cache")
    .upsert([{ image_url: imageUrl, classification }], { onConflict: "image_url" });
  console.log('[classify] Supabase save result:', data, error);
  if (error) console.warn("[garment_cache] write failed:", error.message);
}

/* POST /api/classify-images - { images: string[] } → { results: ("front"|"back")[] },
   one result per input URL, in order. Cache-first; uncached images are classified via
   Gemini and written back to garment_cache. A single image's classification failure
   falls back to "front" rather than failing the whole batch. */
app.post("/api/classify-images", classifyLimiter, async (req, res) => {
  console.log('[classify] Received images:', req.body.images);
  // Belt-and-suspenders alongside the PUBLIC_API_PATHS bypass in the shared /api
  // CORS middleware above (which already sets these for this path) - explicit
  // here too so this endpoint's cross-origin behavior doesn't silently depend on
  // that middleware never changing.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  const images = Array.isArray(req.body?.images)
    ? req.body.images.filter((u) => typeof u === "string" && u)
    : [];
  if (!images.length) {
    return res.status(400).json({ error: "missing_images", message: "images: string[] is required." });
  }
  if (!GEMINI_API_KEY) {
    return res.status(503).json({ error: "gemini_unconfigured", message: "GEMINI_API_KEY not set." });
  }

  const uniqueUrls = [...new Map(
      images.map(url => [url.split('?')[0], url])
  ).values()];

  const results = [];
  for (const url of uniqueUrls) {
    try {
      let classification = await getCachedClassification(url);
      if (!classification) {
        classification = await classifyFrontBack(url);
        await saveClassification(url, classification);
        await new Promise((r) => setTimeout(r, 1100)); // stay under Gemini's 60 RPM
      }
      results.push(classification);
    } catch (err) {
      console.error(`[classify-images] failed for ${url}:`, err?.message || err);
      results.push("front");
    }
  }
  res.json({ results });
});

/* POST /api/store-catalog - { domain, type } → { items: [{ image_url, classification }] }
   Backs "Complete the Look" for a widget/store session (see fetchStoreLookItems in
   fitting-room/app.js): recommends garments already cached for the SAME store domain
   instead of the hardcoded demo PEAR_CATALOG - a real shopper should never be shown
   stock photos of unrelated merchandise. `type` is accepted but NOT filtered on here:
   garment_cache's `classification` column is front|back (see classifyFrontBack above),
   not a garment category, so the client filters these same rows by category itself
   via guessTypeFromUrl(). No cached rows yet for a domain → an empty list, which the
   client treats as "hide the section" rather than falling back to the demo catalog. */
app.post("/api/store-catalog", storeCatalogLimiter, async (req, res) => {
  const domain = typeof req.body?.domain === "string" ? req.body.domain.trim() : "";
  if (!domain) {
    return res.status(400).json({ error: "missing_domain", message: "domain is required." });
  }
  if (!appSupabase) {
    return res.json({ items: [] });   // DB not configured - empty result, not an error the caller must handle
  }
  try {
    const { data, error } = await appSupabase
      .from("garment_cache")
      .select("image_url, classification")
      .ilike("image_url", `%${domain}%`)
      .limit(8);
    if (error) throw error;
    res.json({ items: data || [] });
  } catch (err) {
    console.error("[store-catalog] query failed:", err?.message || err);
    res.status(500).json({ error: "query_failed", message: err?.message || String(err) });
  }
});

app.all("/api/*", (req, res) => {
  // Previously silent - a 404 here left zero trace in the server logs, making
  // it impossible to tell an unmatched API route from a client-side failure.
  console.warn(`[api] 404 - no route matched: ${req.method} ${req.originalUrl}`);
  res.status(404).json({ error: "not_found", message: `No API route for ${req.method} ${req.path}` });
});

/* ── Embeddable widget (pear-widget.js) ────────────────────────────────────
   Served with an explicit route so it carries CORS + cache headers - stores
   embed it with a plain <script src> from any origin. */
app.get("/widget/pear-widget.js", (req, res) => {
  res.setHeader("Content-Type", "application/javascript");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=3600");
  res.sendFile(path.join(__dirname, "widget/pear-widget.js"));
});

/* Store-integration guide (widget/pear-widget-guide.html). */
app.get("/widget/guide", (req, res) => {
  res.sendFile(path.join(__dirname, "widget/pear-widget-guide.html"));
});

/* ── Fitting-room entry point (language bootstrap) ───────────────────────────
   Was plain static (matched by the page-router's directory-index candidate
   below); now an explicit route so a server-computed default language can be
   injected into <head> before the page ever paints - Hebrew for Israeli
   visitors (Vercel's edge-set x-vercel-ip-country), English for everyone else,
   including when the header is missing (local dev, non-Vercel hosts).
   window.__PEAR_DEFAULT_LANG__ is only the FALLBACK: app.js prefers a stored
   localStorage["pear_lang"] choice when one exists, on every later visit.
   The file changes rarely, so it's read from disk once and cached in memory -
   every request after that is just a header check + string substitution. */
let _fittingRoomHtmlCache = null;
function getFittingRoomHtml() {
  if (_fittingRoomHtmlCache === null) {
    _fittingRoomHtmlCache = fs.readFileSync(path.join(__dirname, "fitting-room/index.html"), "utf8");
  }
  return _fittingRoomHtmlCache;
}
app.get(["/fitting-room", "/fitting-room/"], (req, res) => {
  const lang = req.headers["x-vercel-ip-country"] === "IL" ? "he" : "en";
  const html = getFittingRoomHtml().replace(
    "<head>",
    `<head>\n    <script>window.__PEAR_DEFAULT_LANG__=${JSON.stringify(lang)};</script>`
  );
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(html);
});

/* No root redirect: the dashboard IS index.html at the repo root, so the page
   router below resolves "/" straight to it. (This previously redirected to
   /admin/, which no longer exists — that path would now fall through to this
   same index.html but with a /admin/ base URL, so admin.css/admin.js would
   resolve to /admin/* and get served the HTML fallback instead of CSS/JS.) */

/* ── Static hosting ──────────────────────────────────────────────────────── */
const uiRoot = __dirname;

/* The deployment holds the server's own files beside the pages. They are no page's business. */
app.use((req, res, next) => {
  let p; try { p = path.posix.normalize("/" + decodeURIComponent(req.path).replace(/\\/g, "/")).toLowerCase(); } catch { return res.sendStatus(400); }
  if (/^\/(server\.js|(lib|docs|test|scripts|scanner|node_modules)(\/|$)|(package|package-lock|vercel)\.json$)|\.(sql|md)$/.test(p)) return res.status(404).json({ error: "not_found" });
  next();
});

/* serve-static for all assets (JS, CSS, images, fonts…) */
app.use(express.static(uiRoot, { extensions: ["html"], index: false }));

/* Page router - resolves every URL to the right HTML file under ui/ */
app.use((req, res) => {
  const candidates = [
    path.join(uiRoot, req.path),                     // exact file
    path.join(uiRoot, req.path, "index.html"),        // directory index
    path.join(uiRoot, req.path.replace(/\/$/, "") + ".html"), // extensionless → .html
    path.join(uiRoot, "index.html"),                  // SPA fallback
  ];
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) {
        console.log(`[page-router] ${req.method} ${req.path} → ${path.relative(uiRoot, file) || "index.html"}`);
        return res.sendFile(file);
      }
    } catch {}
  }
  // Unreachable in practice - candidate 4 (root index.html) always exists, so this
  // route never actually 404s; logged anyway in case that ever changes.
  console.warn(`[page-router] 404 - no file resolved for ${req.method} ${req.path}`);
  res.status(404).json({ error: "not_found", path: req.path });
});

/* ── Start (local only - Vercel manages its own listener) ────────────────── */
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log("\n────────────────────────────────────────────────────────");
    console.log(`  PEAR VTON server → http://localhost:${PORT}`);
    console.log(`  Admin       : http://localhost:${PORT}/`);
    console.log(`  Fitting room: http://localhost:${PORT}/fitting-room/   ← OPEN THIS`);
    console.log(`  Decart      : ${decart ? `SDK ready (${VTON_MODEL}, TTL ${TOKEN_TTL}s)` : "SDK not ready - will use REST fallback"}`);
    console.log(`  Key source  : ${KEY_SOURCE || "(none - set DECART_API_KEY in .env)"}`);
    console.log(`  REST order  : ${REST_ENDPOINTS.join(" → ")}`);
    if (ORIGINS_LOCKED) {
      console.log(`  Origin lock : ${ALLOWED_ORIGINS.join(", ")}`);
    } else {
      console.warn("  ⚠ CORS open : DECART_ALLOWED_ORIGINS not set - all origins allowed.");
      console.warn("    Set it in .env or Vercel env vars before going to production:");
      console.warn("    DECART_ALLOWED_ORIGINS=https://yourstore.vercel.app");
    }
    console.log("────────────────────────────────────────────────────────\n");
  });
}

export default app;
