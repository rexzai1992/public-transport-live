import express, { type ErrorRequestHandler } from "express";
import rateLimit from "express-rate-limit";
import morgan from "morgan";
import path from "node:path";
import { ZodError } from "zod";
import { apiRouter, adminStats, sendAdminPush, DEFAULT_JOURNEY_FEEDS } from "./routes.js";
import { seoRouter } from "./seo.js";
import { timingSafeEqual } from "node:crypto";
import { UpstreamError } from "./http.js";
import { FEEDS, FEED_IDS, type FeedId } from "./config.js";
import { getVehiclePositions } from "./gtfsRealtime.js";
import { bumpPageView, setContactOff } from "./stats.js";
import { ADMIN_HTML } from "./adminPage.js";

const app = express();
const port = Number(process.env.PORT ?? 3000);

/* Behind a reverse proxy the app should not also be reachable directly, so the
   bind address is configurable. Set HOST=127.0.0.1 in production; the default
   keeps local development reachable from other devices on the network. */
const host = process.env.HOST ?? "0.0.0.0";

/* Behind nginx; trust exactly one proxy hop so rate limiting sees the real
   client IP from X-Forwarded-For instead of 127.0.0.1 for everyone. */
app.set("trust proxy", 1);

app.use(morgan("dev"));
app.use(express.json({ limit: "16kb" }));

/* Security headers. The API is read-only JSON and the shell is same-origin
   static files, so the policy can be strict. connect-src lists the two hosts
   the page itself calls out to (map tiles, fonts). */
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

/* Rate limits: generous for one human, hostile to a script. The journey
   planner burns CPU and Singapore vehicle lookups burn LTA key quota —
   those two get tighter buckets than plain cached reads. */
const SPECIFIC_LIMITS = ["/api/journey", "/api/places", "/api/rapid-bus/sg-bus/vehicles", "/api/rapid-bus/sg-bus/map", "/api/flights"];
const readLimiter = rateLimit({
  windowMs: 60_000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  // Paths with their own limiter shouldn't also drain (and re-label) this one.
  skip: (req) => SPECIFIC_LIMITS.some((path) => req.originalUrl.startsWith(path))
});
const journeyLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const vehicleLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });
/* Flights ride on free community feeds (adsb.fi wants ~1 req/s total), so the
   scarce resource is upstream goodwill, not our CPU. Tiles need at most
   9 calls per 15 s refresh = 36/min per viewer; 120 leaves headroom without
   letting one tab starve the feed for everyone. Lookups are rarer still. */
const flightTileLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });
const flightLookupLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
/* Place search forwards to Photon, a shared community geocoder; a person
   typing makes a request per pause, so 60/min is plenty for a human. */
const placeLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });
app.use("/api/journey", journeyLimiter);
app.use("/api/places", placeLimiter);
app.use(["/api/rapid-bus/sg-bus/vehicles", "/api/rapid-bus/sg-bus/map"], vehicleLimiter);
app.use(["/api/flights/route", "/api/flights/find"], flightLookupLimiter);
app.use("/api/flights", flightTileLimiter);
app.use("/api", readLimiter);

/* The Android shell serves its pages from the app bundle, so its API calls are
   cross-origin. Everything here is read-only public transit data, so GET is
   opened up; set CORS_ORIGIN to pin it to one origin instead. */
/* The web app is one pinned origin, but the Android/iOS shell runs at
   Capacitor's own origins (https://localhost, capacitor://localhost). Those
   must be allowed too or every API call from the APK is CORS-blocked and the
   app wrongly shows "Offline". Reflect the request origin when it is on the
   allow-list; fall back to the pinned web origin otherwise. */
const pinnedOrigin = process.env.CORS_ORIGIN ?? "*";
const allowedOrigins = new Set([pinnedOrigin, "https://localhost", "capacitor://localhost", "http://localhost"]);

app.use("/api", (req, res, next) => {
  const origin = req.headers.origin;
  if (pinnedOrigin === "*") {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else {
    res.setHeader("Access-Control-Allow-Origin", pinnedOrigin);
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Vary", "Origin");

  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});

/* The service worker and the HTML shell must never sit in the browser's HTTP
   cache. express.static sends no Cache-Control, so browsers heuristic-cache
   both — and a browser that holds an old sw.js keeps running that worker, which
   then answers from ITS own cache. Edits to public/ never arrive and the app
   stays frozen on whatever build was loaded first, with no way to tell. These
   two files are small and must always be the server's real answer. */
app.use((req, res, next) => {
  if (req.path === "/sw.js" || req.path === "/" || req.path.endsWith(".html")) {
    res.setHeader("Cache-Control", "no-store, must-revalidate");
  }
  next();
});

/* Page views, split into known crawlers/scripts and everything else, so the
   admin panel can say how much of the traffic is people. Only the user
   agent's category is counted; nothing about the visitor is stored. */
const COUNTED_PAGES = /^\/(?:$|routes$|route\/|go\/|faq$)/;
app.use((req, _res, next) => {
  if (req.method === "GET" && COUNTED_PAGES.test(req.path)) {
    try {
      bumpPageView(req.get("user-agent"));
    } catch {
      /* stats are best-effort */
    }
  }
  next();
});

/* Admin panel: aggregate usage numbers behind Basic auth. Off entirely (404)
   until ADMIN_PASS is set, so a forgotten env var fails closed, not open. */
function requireAdmin(req: express.Request, res: express.Response): boolean {
  const pass = process.env.ADMIN_PASS;
  if (!pass) {
    res.status(404).end();
    return false;
  }
  const header = req.headers.authorization ?? "";
  const expected = `Basic ${Buffer.from(`admin:${pass}`).toString("base64")}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (!ok) {
    res.setHeader("WWW-Authenticate", 'Basic realm="admin"');
    res.status(401).end();
    return false;
  }
  return true;
}

app.get("/my-admin/data", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.json(adminStats());
});

app.get("/my-admin/api-check", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");

  const checkedAt = new Date().toISOString();
  const feeds = await Promise.all(FEED_IDS.map(async (id) => {
    const definition = FEEDS[id];
    if (!definition.realtimeUrl) {
      return { id, label: definition.label, status: "not-configured", vehicles: 0, latencyMs: 0 };
    }
    if (id === "sg-bus") {
      return {
        id,
        label: definition.label,
        status: process.env.LTA_ACCOUNT_KEY ? "configured" : "missing-key",
        vehicles: 0,
        latencyMs: 0,
        note: "Live arrivals are checked per stop and route."
      };
    }

    const started = Date.now();
    try {
      const vehicles = await getVehiclePositions(id as FeedId);
      const newestTimestamp = vehicles.reduce<string | undefined>((newest, vehicle) =>
        vehicle.timestamp && (!newest || vehicle.timestamp > newest) ? vehicle.timestamp : newest, undefined);
      return {
        id,
        label: definition.label,
        status: vehicles.length ? "live" : "connected-empty",
        vehicles: vehicles.length,
        latencyMs: Date.now() - started,
        newestTimestamp
      };
    } catch (error) {
      return {
        id,
        label: definition.label,
        status: "unavailable",
        vehicles: 0,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : "Unknown error"
      };
    }
  }));

  res.json({ checkedAt, feeds });
});

app.get("/my-admin/push", async (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const title = String(req.query.title ?? "").slice(0, 80).trim();
  const body = String(req.query.body ?? "").slice(0, 300).trim();
  if (!title || !body) {
    res.status(400).json({ error: "title and body required" });
    return;
  }
  try {
    const result = await sendAdminPush(title, body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
});

/* Switch the WhatsApp feedback button off (or back on) for everyone. */
app.get("/my-admin/contact", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.query.off === "1" || req.query.off === "0") setContactOff(req.query.off === "1");
  res.json(adminStats().contact);
});

app.get("/my-admin", (req, res) => {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(ADMIN_HTML);
});

/* Route landing pages + dynamic sitemap, registered before the static dir so
   /sitemap.xml here beats the old hand-written file. */
app.use(seoRouter);

/* Leaflet and the icons change roughly never; letting the browser hold them
   for a week removes a handful of ~200ms revalidation round trips per load.
   Everything else keeps the default (revalidate every time) so deploys land. */
/* Basemap for route maps: an OpenStreetMap extract of Malaysia + Singapore
   (Protomaps PMTiles, ~300 MB) in data/tiles/, read by the browser with
   HTTP range requests. Self-hosted so no third-party tile licence applies;
   open to other origins because the travel guide (travel-guide.kaynx1.com)
   draws its maps from the same file. Rebuild: see docs/basemap.md. */
app.use(
  "/tiles",
  (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, ETag");
    next();
  },
  express.static(path.join(process.cwd(), "data", "tiles"), { maxAge: "1d", fallthrough: false })
);

app.use(
  express.static(path.join(process.cwd(), "public"), {
    setHeaders: (res, filePath) => {
      const rel = path.relative(path.join(process.cwd(), "public"), filePath);
      if (rel.startsWith("vendor") || rel.startsWith("assets")) {
        res.setHeader("Cache-Control", "public, max-age=604800");
      }
    }
  })
);

/* Browsers and home-screen shortcuts ask for these fixed paths even though the
   pages declare their icons; answer with the app icon instead of a 404. */
const appIcon = path.join(process.cwd(), "public", "assets", "icon-192.png");
for (const iconPath of ["/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]) {
  app.get(iconPath, (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=604800");
    res.type("png").sendFile(appIcon);
  });
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api", apiRouter);

const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ZodError) {
    res.status(400).json({
      error: "Invalid request",
      issues: error.issues
    });
    return;
  }

  if (error instanceof UpstreamError) {
    res.status(error.statusCode).json({
      error: error.message
    });
    return;
  }

  /* Express and body-parser mark client faults (bad %-encoding, malformed or
     oversized JSON) with a 4xx status; those are the caller's, not ours. */
  const status = Number((error as { status?: unknown; statusCode?: unknown })?.status ?? (error as { statusCode?: unknown })?.statusCode);
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? "Request too large" : "Bad request" });
    return;
  }

  /* Unexpected errors: log the detail, hand the client a generic line —
     internal messages (paths, upstream hostnames) are not for the public. */
  console.error("Unhandled error:", error);
  res.status(500).json({ error: "Internal server error" });
};

app.use(errorHandler);

app.listen(port, host, () => {
  console.log(`Rapid Bus Maps Handler listening on http://${host}:${port}`);
  primeJourneyNetwork();
});

/* Building the journey network means fetching and parsing every default feed —
   sixteen of them now — which measured 26 seconds cold against 0.6 warm. Left
   lazy, that whole cost lands on whoever happens to make the first journey
   request after a restart or the daily rollover, and 26 seconds of spinner is
   indistinguishable from a broken app.

   So it is built at boot instead, in the background: the server is already
   serving routes and vehicles while this runs, and a failure only means the
   first real request rebuilds it the old way. Nothing depends on it finishing. */
function primeJourneyNetwork(): void {
  const started = Date.now();
  import("./journey.js")
    .then(({ getNetwork }) => getNetwork(DEFAULT_JOURNEY_FEEDS))
    .then((network) => {
      console.log(
        `[journey] network ready in ${((Date.now() - started) / 1000).toFixed(1)}s ` +
          `(${network.stops.size} stops, ${network.patterns.length} patterns)`
      );
    })
    .catch((error) => {
      console.warn("[journey] priming failed, will build on first request:", error?.message ?? error);
    });

  /* The journey feeds are most but not all of them (Penang rides outside the
     planner). /route-index wants every feed warm, so top up the stragglers. */
  Promise.all([import("./gtfsStatic.js"), import("./config.js")])
    .then(([{ getStaticFeed }, { FEED_IDS }]) =>
      Promise.allSettled(FEED_IDS.map((id) => getStaticFeed(id)))
    )
    .catch(() => {
      /* best effort; the first request loads whatever is missing */
    });
}
