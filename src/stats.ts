/* Usage statistics for the admin panel. Aggregate counters only — no IPs, no
   sessions, no identities: totals, a per-day breakdown, and which routes get
   opened. File-backed with debounced writes so a pm2 restart keeps history.
   Everything here is best-effort; stats must never take the app down. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

type DayStats = {
  visits: number;
  api: number;
  routeViews: number;
  journeys: number;
  nearby: number;
  flights: number;
  /** Seconds of visible, foreground use across all sessions. */
  activeSec: number;
  /** Visits arriving from an installed surface. */
  pwa: number;
  apk: number;
  /** Guide (blog) page views, and app visits that came from the guide. */
  guideViews: number;
  fromGuide: number;
  /** Sessions that stayed at least 30 s / 3 min / 10 min — each counted once. */
  s30: number;
  s3m: number;
  s10m: number;
  /** HTML page requests (app shell, route, journey and guide-hub pages),
      and the part of them sent by a known crawler or script. */
  pageViews: number;
  botViews: number;
  /** Taps on the "Chat on WhatsApp" feedback button. */
  waTaps: number;
};

/** Per-day breakdowns behind the admin filters. Labels and counts only. */
type DayDetail = {
  geo: Record<string, number>;
  routes: Record<string, number>;
  guide: Record<string, number>;
  bots: Record<string, number>;
};

type Stats = {
  startedTracking: string;
  visits: number;
  days: Record<string, DayStats>;
  routes: Record<string, number>;
  /** Display name per route key, recorded when the route is opened. */
  routeNames: Record<string, string>;
  /** In-app ratings and improvement suggestions, newest last, capped. */
  feedback: { at: string; stars: number; msg?: string }[];
  /** Home-screen installs observed (Chromium appinstalled events). */
  pwaInstalls: number;
  /** Aggregate visitor geography (label -> count). No IPs stored — the IP is
      looked up transiently and discarded, only the country/state label counts. */
  geo: Record<string, number>;
  /** Distinct installed devices seen at least once (counted on first
      standalone open, so it includes iOS and pre-tracking installs). */
  pwaDevices: number;
  apkDevices: number;
  /** Views per guide page, capped like the routes table. */
  guidePages: Record<string, number>;
  /** Same keys as `days`; started 2026-11-23, so older days have none. */
  dayDetail: Record<string, DayDetail>;
  /** Admin switch: true hides the WhatsApp button until switched back on. */
  contactOff: boolean;
};

const DATA_DIR = new URL("../data/", import.meta.url);
const STATS_FILE = new URL("../data/stats.json", import.meta.url);
const LEGACY_VISITS_FILE = new URL("../data/visits.json", import.meta.url);

const EMPTY_DAY: DayStats = { visits: 0, api: 0, routeViews: 0, journeys: 0, nearby: 0, flights: 0, activeSec: 0, s30: 0, s3m: 0, s10m: 0, pwa: 0, apk: 0, guideViews: 0, fromGuide: 0, pageViews: 0, botViews: 0, waTaps: 0 };

function load(): Stats {
  try {
    const parsed = JSON.parse(readFileSync(STATS_FILE, "utf-8")) as Stats;
    if (parsed && typeof parsed.visits === "number") {
      return { ...parsed, days: parsed.days ?? {}, routes: parsed.routes ?? {}, routeNames: parsed.routeNames ?? {}, feedback: parsed.feedback ?? [], pwaInstalls: parsed.pwaInstalls ?? 0, pwaDevices: parsed.pwaDevices ?? 0, apkDevices: parsed.apkDevices ?? 0, guidePages: parsed.guidePages ?? {}, geo: parsed.geo ?? {}, dayDetail: parsed.dayDetail ?? {}, contactOff: parsed.contactOff ?? false };
    }
  } catch {
    /* first run, or the file is gone */
  }
  // Carry the pre-panel visit total forward rather than resetting to zero.
  let legacyVisits = 0;
  try {
    legacyVisits = Number(JSON.parse(readFileSync(LEGACY_VISITS_FILE, "utf-8")).visits) || 0;
  } catch {
    /* none */
  }
  return {
    startedTracking: new Date().toISOString().slice(0, 10),
    visits: legacyVisits,
    days: {},
    routes: {},
    routeNames: {},
    feedback: [],
    pwaInstalls: 0,
    pwaDevices: 0,
    apkDevices: 0,
    guidePages: {},
    geo: {},
    dayDetail: {},
    contactOff: false
  };
}

const stats = load();

let writeQueued = false;
function persist() {
  if (writeQueued) return;
  writeQueued = true;
  setTimeout(() => {
    writeQueued = false;
    try {
      mkdirSync(DATA_DIR, { recursive: true });
      writeFileSync(STATS_FILE, JSON.stringify(stats));
    } catch {
      /* kept in memory until the next successful write */
    }
  }, 3000);
}

/* Malaysia/Singapore share UTC+8; day boundaries follow the app's users. */
function today(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function day(): DayStats {
  const key = today();
  let entry = stats.days[key];
  if (entry) {
    // Days recorded before these fields existed must not NaN the sums.
    entry.activeSec ??= 0;
    entry.s30 ??= 0;
    entry.s3m ??= 0;
    entry.s10m ??= 0;
    entry.pwa ??= 0;
    entry.apk ??= 0;
    entry.guideViews ??= 0;
    entry.fromGuide ??= 0;
    entry.pageViews ??= 0;
    entry.botViews ??= 0;
    entry.waTaps ??= 0;
  }
  if (!entry) {
    entry = { ...EMPTY_DAY };
    stats.days[key] = entry;
    // Keep two months of days; the totals carry the rest.
    const keys = Object.keys(stats.days).sort();
    while (keys.length > 62) {
      const old = keys.shift()!;
      delete stats.days[old];
      delete stats.dayDetail[old];
    }
  }
  return entry;
}

/* One day's breakdown table. Each is capped so a crawler walking every
   route page cannot grow the file without bound. */
const DETAIL_CAP = 150;

function bumpDetail(table: keyof DayDetail, label: string): void {
  const key = today();
  const detail = (stats.dayDetail[key] ??= { geo: {}, routes: {}, guide: {}, bots: {} });
  const counts = detail[table];
  if (counts[label] === undefined && Object.keys(counts).length >= DETAIL_CAP) return;
  counts[label] = (counts[label] ?? 0) + 1;
}

/* Known crawlers and scripts by user agent. Anything else counts as a
   person: a browser that hides what it is cannot be told apart here, which
   is why the dashboard also shows how many visits ran the app's script. */
const BOT_AGENTS: [RegExp, string][] = [
  [/googlebot|google-inspectiontool|storebot-google|adsbot-google|mediapartners-google/i, "Google"],
  [/bingbot|bingpreview|msnbot/i, "Bing"],
  [/gptbot|chatgpt-user|oai-searchbot/i, "OpenAI"],
  [/claudebot|claude-user|claude-searchbot|anthropic-ai/i, "Anthropic"],
  [/perplexitybot|perplexity-user/i, "Perplexity"],
  [/bytespider|tiktokspider/i, "ByteDance"],
  [/applebot/i, "Apple"],
  [/yandex/i, "Yandex"],
  [/baiduspider/i, "Baidu"],
  [/duckduckbot|duckassistbot/i, "DuckDuckGo"],
  [/petalbot/i, "Petal"],
  [/ahrefsbot|semrushbot|mj12bot|dotbot|dataforseobot|serpstatbot|blexbot/i, "SEO crawler"],
  [/facebookexternalhit|meta-externalagent|facebookbot|twitterbot|slackbot|discordbot|telegrambot|whatsapp|linkedinbot/i, "Link preview"],
  [/headlesschrome|phantomjs|puppeteer|playwright|selenium/i, "Headless browser"],
  [/curl|wget|python|go-http|okhttp|java\/|scrapy|axios|node-fetch|httpclient|libwww|zgrab|masscan|censys|nmap|nuclei/i, "Script"],
  [/bot|crawl|spider|slurp|scan|monitor|uptime|preview|fetch/i, "Other bot"]
];

export function botName(userAgent: string | undefined): string | null {
  const ua = String(userAgent ?? "").trim();
  if (!ua) return "No user agent";
  for (const [pattern, name] of BOT_AGENTS) {
    if (pattern.test(ua)) return name;
  }
  return null;
}

export function bumpPageView(userAgent: string | undefined): void {
  const entry = day();
  entry.pageViews += 1;
  const bot = botName(userAgent);
  if (bot) {
    entry.botViews += 1;
    bumpDetail("bots", bot);
  }
  persist();
}

export function bumpVisit(src?: string): number {
  stats.visits += 1;
  const entry = day();
  entry.visits += 1;
  if (src === "pwa") entry.pwa += 1;
  else if (src === "apk") entry.apk += 1;
  persist();
  return stats.visits;
}

export function bumpInstall(): void {
  stats.pwaInstalls += 1;
  persist();
}

const MY_STATES: Record<string, string> = {
  "01": "Johor", "02": "Kedah", "03": "Kelantan", "04": "Melaka", "05": "Negeri Sembilan",
  "06": "Pahang", "07": "Penang", "08": "Perak", "09": "Perlis", "10": "Selangor",
  "11": "Terengganu", "12": "Sabah", "13": "Sarawak", "14": "Kuala Lumpur",
  "15": "Labuan", "16": "Putrajaya"
};

export function bumpGeo(country: string, region: string): void {
  let label: string;
  if (country === "MY") label = `Malaysia · ${MY_STATES[region] || region || "Unknown"}`;
  else if (country === "SG") label = "Singapore";
  else if (country) label = country;
  else label = "Unknown";
  stats.geo[label] = (stats.geo[label] ?? 0) + 1;
  bumpDetail("geo", label);
  const entries = Object.entries(stats.geo);
  if (entries.length > 300) {
    entries.sort((a, b) => b[1] - a[1]);
    stats.geo = Object.fromEntries(entries.slice(0, 200));
  }
  persist();
}

export function bumpGuideView(page: string): void {
  day().guideViews += 1;
  stats.guidePages[page] = (stats.guidePages[page] ?? 0) + 1;
  bumpDetail("guide", page);
  const entries = Object.entries(stats.guidePages);
  if (entries.length > 200) {
    entries.sort((a, b) => b[1] - a[1]);
    stats.guidePages = Object.fromEntries(entries.slice(0, 150));
  }
  persist();
}

export function bumpFromGuide(): void {
  day().fromGuide += 1;
  persist();
}

export function bumpDevice(kind: "pwa" | "apk"): void {
  if (kind === "pwa") stats.pwaDevices += 1;
  else stats.apkDevices += 1;
  persist();
}

export function bumpApi(): void {
  day().api += 1;
  persist();
}

export function bumpDay(field: "routeViews" | "journeys" | "nearby" | "flights"): void {
  day()[field] += 1;
  persist();
}

export function bumpActive(seconds: number): void {
  day().activeSec += Math.max(0, Math.min(600, Math.round(seconds)));
  persist();
}

export function bumpTier(tier: "30s" | "3m" | "10m"): void {
  const entry = day();
  if (tier === "30s") entry.s30 += 1;
  else if (tier === "3m") entry.s3m += 1;
  else entry.s10m += 1;
  persist();
}

export function bumpRoute(key: string, name?: string): void {
  stats.routes[key] = (stats.routes[key] ?? 0) + 1;
  bumpDetail("routes", key);
  if (name) {
    stats.routeNames[key] = name;
  }
  // Cap the table: when it grows past 500 routes, drop the coldest ones.
  const entries = Object.entries(stats.routes);
  if (entries.length > 500) {
    entries.sort((a, b) => b[1] - a[1]);
    stats.routes = Object.fromEntries(entries.slice(0, 400));
    const kept = new Set(Object.keys(stats.routes));
    for (const staleKey of Object.keys(stats.routeNames)) {
      if (!kept.has(staleKey)) delete stats.routeNames[staleKey];
    }
  }
  persist();
}

/* WhatsApp feedback button. It switches itself off for the rest of the day
   once `dailyLimit` people have tapped it, and the admin can switch it off
   outright; either way the app falls back to the in-app feedback form. */
export function contactState(dailyLimit: number): { enabled: boolean; tapsToday: number; manualOff: boolean; limit: number } {
  const tapsToday = stats.days[today()]?.waTaps ?? 0;
  return { enabled: !stats.contactOff && tapsToday < dailyLimit, tapsToday, manualOff: stats.contactOff, limit: dailyLimit };
}

export function bumpWaTap(): void {
  day().waTaps += 1;
  persist();
}

export function setContactOff(off: boolean): void {
  stats.contactOff = off;
  persist();
}

export function addFeedback(stars: number, msg?: string): void {
  stats.feedback.push({
    at: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " "),
    stars,
    msg: msg?.slice(0, 500) || undefined
  });
  if (stats.feedback.length > 200) {
    stats.feedback = stats.feedback.slice(-200);
  }
  persist();
}

export function visitTotal(): number {
  return stats.visits;
}

export function getStats() {
  return {
    startedTracking: stats.startedTracking,
    visits: stats.visits,
    today: { ...(stats.days[today()] ?? EMPTY_DAY) },
    days: stats.days,
    topRoutes: Object.entries(stats.routes)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([key, count]) => ({ key, name: stats.routeNames[key] ?? key, count })),
    pwaInstalls: stats.pwaInstalls,
    geo: Object.entries(stats.geo).sort((a, b) => b[1] - a[1]).slice(0, 20),
    guidePages: Object.entries(stats.guidePages).sort((a, b) => b[1] - a[1]).slice(0, 12),
    // Everything the dashboard filters on: all-time tables, per-day detail.
    allRoutes: stats.routes,
    routeNames: stats.routeNames,
    allGeo: stats.geo,
    allGuidePages: stats.guidePages,
    dayDetail: stats.dayDetail,
    pwaDevices: stats.pwaDevices,
    apkDevices: stats.apkDevices,
    feedback: stats.feedback.slice(-40).reverse(),
    allFeedback: stats.feedback.slice().reverse(),
    feedbackAvg: stats.feedback.length
      ? Math.round((stats.feedback.reduce((sum, f) => sum + f.stars, 0) / stats.feedback.length) * 10) / 10
      : null,
    feedbackCount: stats.feedback.length,
    uptimeSeconds: Math.round(process.uptime()),
    memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    /* Zone boundaries for the admin gauges. Memory limit mirrors pm2's
       --max-memory-restart; the API budget is a soft self-imposed line to
       notice growth before upstreams or the box do. */
    memoryLimitMb: 1200,
    apiSoftBudget: 100000
  };
}
