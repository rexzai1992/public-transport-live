import { type FeedId, FEEDS } from "./config.js";
import { getStaticFeed } from "./gtfsStatic.js";
import { gtfsTimeToMinutes, type MalaysiaClock } from "./schedule.js";
import { providerProfile } from "./providers/profiles.js";
import { partitionByClock, serviceClock } from "./providers/normalization.js";
import type { StaticGtfsFeed } from "./types.js";
import { makeDocs, queryVariants, scoreDocs, type SearchDoc } from "./search.js";

/* ---------------------------------------------------------------------------
   A journey planner over the GTFS feeds.

   The network is a set of PATTERNS (one route + direction), each holding its
   ordered stops, the running-time offsets from the start of a trip, and the
   times trips begin. Rail publishes headways rather than trips, so its trips
   are the headway slots sharing one offsets array — cheap to hold and exact to
   query. Neither Prasarana nor KTMB ships transfers.txt, so interchanges are
   inferred from station names and walking distance.
--------------------------------------------------------------------------- */

const WALK_SPEED_M_PER_MIN = 80; // ~4.8 km/h
const MAX_ORIGIN_WALK_M = 1200;
const MAX_TRANSFER_WALK_M = 400;
/** Minutes added to any interchange for platform changes and boarding. */
const TRANSFER_PENALTY_MIN = 3;
/** Minimum time to change vehicles at the SAME stop or platform. Without it
    the planner offered "arrive 08:14, board 08:14" connections that a few
    seconds of delay break. Walked transfers already carry the penalty above. */
const SAME_STOP_CHANGE_MIN = 2;
const MAX_ROUNDS = 4; // up to 3 transfers
/** Alternatives arriving more than this after the fastest are not kept. */
const ALTERNATIVE_SLACK_MIN = 30;
const NETWORK_TTL_MS = 6 * 60 * 60 * 1000;

export type StopRef = {
  key: string;
  feed: FeedId;
  stopId: string;
  name: string;
  lat: number;
  lon: number;
};

type Pattern = {
  feed: FeedId;
  routeId: string;
  routeName: string;
  routeColor?: string;
  headsign?: string;
  directionId?: string;
  mode: "bus" | "rail";
  stopKeys: string[];
  /** trips[i].start + offsets[j] = departure minute at stop j. */
  trips: { start: number; offsets: number[] }[];
};

type Network = {
  builtAt: number;
  /** IANA zone every feed in this network keeps its timetable in. */
  timeZone: string;
  serviceDay: string;
  stops: Map<string, StopRef>;
  /** stop key -> the feed's other names for it (translations.txt), searched
      alongside the name but never shown or returned. */
  altNames: Map<string, string[]>;
  patterns: Pattern[];
  /** stop key -> indices into patterns that serve it */
  patternsByStop: Map<string, number[]>;
  /** stop key -> walkable neighbours */
  transfers: Map<string, { key: string; minutes: number; meters: number }[]>;
};

export type WalkLeg = {
  kind: "walk";
  from: StopRef | { name: string; lat: number; lon: number };
  to: StopRef | { name: string; lat: number; lon: number };
  meters: number;
  minutes: number;
};

export type RideLeg = {
  kind: "ride";
  feed: FeedId;
  mode: "bus" | "rail";
  routeId: string;
  routeName: string;
  routeColor?: string;
  headsign?: string;
  /** Which direction of the route this leg rides, for platform lookups. */
  directionId?: string;
  from: StopRef;
  to: StopRef;
  departure: string;
  arrival: string;
  minutes: number;
  stopCount: number;
  intermediate: string[];
  /** Every stop from boarding to alighting, with its own time, so the leg can
      be drawn and read stop by stop. stopId doubles as the station code that
      appears on rail signage (KJ14, KG16, AG18). */
  path: { stopId: string; name: string; lat: number; lon: number; time: string }[];
};

export type Journey = {
  departure: string;
  arrival: string;
  totalMinutes: number;
  transfers: number;
  walkMeters: number;
  legs: (WalkLeg | RideLeg)[];
};

const networkCache = new Map<string, Network>();

/* --------------------------- network construction ----------------------- */

function stopKey(feed: FeedId, stopId: string): string {
  return `${feed}:${stopId}`;
}

function haversineMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Station names differ cosmetically between lines; compare them loosely. */
function normalizeName(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b(LRT|MRT|KTM|BRT|MONORAIL|STESEN|STATION|HENTIAN)\b/g, "")
    .replace(/\([^)]*\)/g, "")
    // Every script's letters, so Chinese/Japanese station names don't all
    // collapse to "" and merge into one.
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function buildPatternsForFeed(
  feedId: FeedId,
  feed: StaticGtfsFeed,
  activeServices: Set<string>,
  stops: Map<string, StopRef>
): Pattern[] {
  const patterns: Pattern[] = [];
  const mode = FEEDS[feedId].mode;

  for (const [routeId, trips] of feed.tripsByRouteId) {
    const route = feed.routes.get(routeId);
    const routeName = route?.shortName || route?.longName || routeId;

    // Group this route's trips by the stop sequence they actually serve, so a
    // short-turn does not get mixed into the full-length pattern.
    const groups = new Map<string, { trip: (typeof trips)[number]; stopIds: string[]; times: number[] }[]>();

    for (const trip of trips) {
      if (trip.serviceId && activeServices.size && !activeServices.has(trip.serviceId)) {
        continue;
      }
      const stopTimes = feed.stopTimesByTripId.get(trip.tripId) ?? [];
      if (stopTimes.length < 2) {
        continue;
      }

      const stopIds: string[] = [];
      const times: number[] = [];
      for (const stopTime of stopTimes) {
        const at = gtfsTimeToMinutes(stopTime.departureTime ?? stopTime.arrivalTime);
        if (at === undefined || !feed.stops.has(stopTime.stopId)) {
          continue;
        }
        stopIds.push(stopTime.stopId);
        times.push(at);
      }
      if (stopIds.length < 2) {
        continue;
      }

      const signature = `${trip.directionId ?? "0"}|${stopIds.join(">")}`;
      const bucket = groups.get(signature);
      if (bucket) {
        bucket.push({ trip, stopIds, times });
      } else {
        groups.set(signature, [{ trip, stopIds, times }]);
      }
    }

    for (const bucket of groups.values()) {
      const first = bucket[0];
      const keys = first.stopIds.map((stopId) => {
        const key = stopKey(feedId, stopId);
        if (!stops.has(key)) {
          const stop = feed.stops.get(stopId)!;
          stops.set(key, {
            key,
            feed: feedId,
            stopId,
            name: stop.name,
            lat: stop.lat,
            lon: stop.lon
          });
        }
        return key;
      });

      const trips: Pattern["trips"] = [];

      for (const entry of bucket) {
        const base = entry.times[0];
        const offsets = entry.times.map((t) => t - base);
        const frequencies = feed.frequenciesByTripId.get(entry.trip.tripId) ?? [];

        if (frequencies.length) {
          // Headway-based: one offsets array, many start times.
          for (const window of frequencies) {
            const start = gtfsTimeToMinutes(window.startTime);
            const end = gtfsTimeToMinutes(window.endTime);
            const headway = window.headwaySeconds / 60;
            if (start === undefined || end === undefined || headway <= 0) {
              continue;
            }
            for (let departure = start; departure < end; departure += headway) {
              trips.push({ start: Math.round(departure), offsets });
            }
          }
        } else {
          trips.push({ start: base, offsets });
        }
      }

      if (!trips.length) {
        continue;
      }

      trips.sort((a, b) => a.start - b.start);
      patterns.push({
        feed: feedId,
        routeId,
        routeName,
        routeColor: route?.color,
        headsign: first.trip.headsign,
        directionId: first.trip.directionId,
        mode,
        stopKeys: keys,
        trips
      });
    }
  }

  return patterns;
}

async function buildNetwork(feedIds: FeedId[], clock: MalaysiaClock, timeZone: string): Promise<Network> {
  const stops = new Map<string, StopRef>();
  const patterns: Pattern[] = [];

  /* Feeds are FETCHED concurrently and only then folded in, in order.

     This loop used to await each feed in turn, which was tolerable at six feeds
     and is not at sixteen: the first journey request after the daily rollover
     paid every download and parse end to end. Pattern building still runs
     sequentially because it mutates the shared `stops` map, and keeping the
     order fixed keeps pattern indices stable for a given feed list.

     A feed that fails is skipped, not fatal — one operator having a bad day
     must not take journey planning down with it. */
  const { activeServiceIds } = await import("./schedule.js");
  const loaded = await Promise.all(
    feedIds.map(async (feedId) => ({
      feedId,
      feed: await getStaticFeed(feedId).catch(() => null)
    }))
  );

  for (const { feedId, feed } of loaded) {
    if (!feed) {
      continue;
    }
    const active = activeServiceIds(feed, clock);
    patterns.push(...buildPatternsForFeed(feedId, feed, active, stops));
  }

  const altNames = new Map<string, string[]>();
  for (const { feedId, feed } of loaded) {
    for (const [stopId, stop] of feed?.stops ?? []) {
      const key = stopKey(feedId, stopId);
      if (stop.altNames?.length && stops.has(key)) altNames.set(key, stop.altNames);
    }
  }

  const patternsByStop = new Map<string, number[]>();
  patterns.forEach((pattern, index) => {
    for (const key of pattern.stopKeys) {
      const list = patternsByStop.get(key);
      if (list) {
        if (list[list.length - 1] !== index) list.push(index);
      } else {
        patternsByStop.set(key, [index]);
      }
    }
  });

  /* Interchanges. Only stops that some pattern serves are worth linking, and
     they are bucketed into a coarse grid so this stays well clear of comparing
     every stop with every other one. */
  const transfers = new Map<string, { key: string; minutes: number; meters: number }[]>();
  const grid = new Map<string, StopRef[]>();
  const cell = 0.005; // ~550 m
  const served = [...stops.values()].filter((stop) => patternsByStop.has(stop.key));

  for (const stop of served) {
    const gx = Math.floor(stop.lat / cell);
    const gy = Math.floor(stop.lon / cell);
    const key = `${gx},${gy}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(stop);
    else grid.set(key, [stop]);
  }

  for (const stop of served) {
    const gx = Math.floor(stop.lat / cell);
    const gy = Math.floor(stop.lon / cell);
    const near: { key: string; minutes: number; meters: number }[] = [];

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const other of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (other.key === stop.key) {
            continue;
          }
          const meters = haversineMeters(stop.lat, stop.lon, other.lat, other.lon);
          const sameName = normalizeName(stop.name) === normalizeName(other.name);
          // Same-name stations interchange even when the platforms sit apart.
          if (meters <= MAX_TRANSFER_WALK_M || (sameName && meters <= 1000)) {
            near.push({
              key: other.key,
              meters: Math.round(meters),
              minutes: Math.max(1, Math.round(meters / WALK_SPEED_M_PER_MIN)) + TRANSFER_PENALTY_MIN
            });
          }
        }
      }
    }

    if (near.length) {
      near.sort((a, b) => a.meters - b.meters);
      transfers.set(stop.key, near.slice(0, 12));
    }
  }

  return {
    builtAt: Date.now(),
    timeZone,
    serviceDay: clock.date,
    stops,
    altNames,
    patterns,
    patternsByStop,
    transfers
  };
}

/* Builds in flight, keyed exactly like the cache.

   Without this, every request arriving during a cold build started ANOTHER
   one: measured after a restart, a request 2s in waited 17.5s doing its own
   full rebuild while the boot prime was already 2s into the identical work.
   Concurrent callers now await the same build. */
const networkBuilds = new Map<string, Promise<Network>>();

/* A network runs on one service clock: departures are minutes after local
   midnight, so feeds can only share a network if their wall clocks agree
   right now. Malaysia and Singapore (both UTC+8) do; a Japan (UTC+9) feed
   does not, and is left out with a warning rather than planned an hour off.
   The first feed sets the clock, so callers list their home feeds first. */
function sameClockFeeds(feedIds: FeedId[], now: Date): { feeds: FeedId[]; timeZone: string } {
  const { timeZone, kept, leftOut } = partitionByClock(feedIds, (id) => providerProfile(id).timeZone, now);
  for (const id of leftOut) {
    console.warn(`journey network: ${id} keeps ${providerProfile(id).timeZone} time, not ${timeZone}; left out`);
  }
  return { feeds: kept, timeZone };
}

/** The service clock a network's departures are measured against. */
export function networkClock(network: Network, now: Date = new Date()): MalaysiaClock {
  return serviceClock(network.timeZone, now);
}

/* The key carries the service date, so every day used to add a whole new
   network (~19k stops) while yesterday's stayed in memory for good — and any
   ?feeds= combination added another. Expired networks go, and the cache is
   capped; the oldest entry leaves first (Map keeps insertion order). */
const NETWORK_CACHE_LIMIT = 6;

function rememberNetwork(cacheKey: string, network: Network): void {
  const now = Date.now();
  for (const [key, entry] of networkCache) {
    if (now - entry.builtAt >= NETWORK_TTL_MS) networkCache.delete(key);
  }
  networkCache.delete(cacheKey);
  while (networkCache.size >= NETWORK_CACHE_LIMIT) {
    const oldest = networkCache.keys().next().value;
    if (oldest === undefined) break;
    networkCache.delete(oldest);
  }
  networkCache.set(cacheKey, network);
}

export function networkCacheSize(): number {
  return networkCache.size;
}

export async function getNetwork(requested: FeedId[]): Promise<Network> {
  // ?feeds=a,a,b is the same network as a,b.
  const { feeds: feedIds, timeZone } = sameClockFeeds([...new Set(requested)], new Date());
  const clock = serviceClock(timeZone);
  const cacheKey = `${[...feedIds].sort().join(",")}|${timeZone}|${clock.date}`;
  const cached = networkCache.get(cacheKey);
  if (cached && Date.now() - cached.builtAt < NETWORK_TTL_MS) {
    return cached;
  }

  const inFlight = networkBuilds.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const build = buildNetwork(feedIds, clock, timeZone)
    .then((network) => {
      rememberNetwork(cacheKey, network);
      return network;
    })
    .finally(() => {
      // Failures must not be cached as "still building" forever.
      networkBuilds.delete(cacheKey);
    });

  networkBuilds.set(cacheKey, build);
  return build;
}

/* ------------------------------- planning ------------------------------- */

type Label = {
  time: number;
  /** How this stop was reached, for reconstructing the itinerary. */
  via?:
    | {
        kind: "ride";
        patternIndex: number;
        boardKey: string;
        boardTime: number;
        tripIndex: number;
        /* Exact positions in the pattern. Loop routes visit a stop twice, so
           indexOf-ing keys at reconstruction picked the wrong visit and the
           journey was thrown away — one bad bus label at the destination then
           hid every valid train underneath it. */
        boardIndex: number;
        alightIndex: number;
      }
    | { kind: "walk"; fromKey: string; meters: number; minutes: number };
};

function formatMinutes(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/** Earliest trip on a pattern departing stop index at or after `time`. */
function earliestTrip(pattern: Pattern, stopIndex: number, time: number): number {
  let lo = 0;
  let hi = pattern.trips.length - 1;
  let found = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pattern.trips[mid].start + pattern.trips[mid].offsets[stopIndex] >= time) {
      found = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  return found;
}

export type PlanRequest = {
  from: { lat: number; lon: number; name?: string };
  to: { lat: number; lon: number; name?: string } | { stopKey: string };
  feeds: FeedId[];
  /** Minutes since midnight MYT; defaults to now. */
  departAfter?: number;
  maxResults?: number;
};

/* RAPTOR (Delling, Pajor & Werneck, 2012), one round per ride.

   Round k holds the earliest arrival at each stop using at most k rides, so
   every round's labels are kept, not just the overall best: the planner can
   then offer the fastest trip AND any slower one with fewer changes, and each
   itinerary is rebuilt from the round it belongs to.

   Two things the earlier scan got wrong, both costing passengers real time:
   it boarded each line at a single stop (the one reached first), so stops
   before it were never ridden from, and a later stop where an EARLIER bus was
   still catchable was never tried. Every stop along the line is now checked
   for a better trip to hop onto, as RAPTOR specifies. */
export async function planJourney(request: PlanRequest): Promise<{
  serviceDay: string;
  departAfter: string;
  journeys: Journey[];
}> {
  const network = await getNetwork(request.feeds);
  return planOnNetwork(network, request, request.departAfter ?? networkClock(network).minutes);
}

/** A built network, for planning against a hand-made one in tests. */
export type JourneyNetwork = Network;

/** planJourney's work on an already-built network: pure, no I/O. */
export function planOnNetwork(
  network: Network,
  request: PlanRequest,
  departAfter: number
): { serviceDay: string; departAfter: string; journeys: Journey[] } {
  // Where can we start, and where are we trying to end up?
  const origins = nearbyStops(network, request.from.lat, request.from.lon, MAX_ORIGIN_WALK_M);
  const targets = resolveTargets(network, request.to);

  if (!origins.length || !targets.size) {
    return { serviceDay: network.serviceDay, departAfter: formatMinutes(departAfter), journeys: [] };
  }

  const journeys = raptor(network, departAfter, origins, targets, request);

  /* RAPTOR finds the earliest ARRIVAL, not the latest departure that still
     makes it: two itineraries can reach the destination at 09:53, one leaving
     at 08:00 and one at 08:02, and either may come out. Searching again from
     just after the fastest one leaves finds the later-leaving equivalent when
     there is one (a light range query; each pass costs a few milliseconds). */
  const bestArrival = Math.min(...journeys.map((journey) => absTimes.get(journey)!.end));
  for (let pass = 0; pass < 2 && Number.isFinite(bestArrival); pass++) {
    const latestStart = Math.max(
      ...journeys.filter((journey) => absTimes.get(journey)!.end === bestArrival).map((journey) => absTimes.get(journey)!.start)
    );
    const later = raptor(network, latestStart + 1, origins, targets, request);
    if (!later.some((journey) => absTimes.get(journey)!.end === bestArrival)) break;
    journeys.push(...later);
  }

  return {
    serviceDay: network.serviceDay,
    departAfter: formatMinutes(departAfter),
    journeys: rankJourneys(journeys, request.maxResults ?? 3)
  };
}

/** One RAPTOR run from departAfter; every candidate journey it finds. */
function raptor(
  network: Network,
  departAfter: number,
  origins: { stop: StopRef; meters: number; minutes: number }[],
  targets: Map<string, { meters: number; minutes: number } | null>,
  request: PlanRequest
): Journey[] {
  /* rounds[k] holds only the stops round k improved; labelAt() falls back to
     earlier rounds, which is RAPTOR's "copy the previous round" without the
     copying. best is the earliest arrival over all rounds, used for pruning. */
  const rounds: Map<string, Label>[] = [];
  const best = new Map<string, number>();
  const labelAt = (round: number, key: string): Label | undefined => {
    for (let k = Math.min(round, rounds.length - 1); k >= 0; k--) {
      const label = rounds[k].get(key);
      if (label) return label;
    }
    return undefined;
  };

  const start = new Map<string, Label>();
  for (const origin of origins) {
    const time = departAfter + origin.minutes;
    if (time < (best.get(origin.stop.key) ?? Infinity)) {
      start.set(origin.stop.key, {
        time,
        via: { kind: "walk", fromKey: "__origin__", meters: origin.meters, minutes: origin.minutes }
      });
      best.set(origin.stop.key, time);
    }
  }
  rounds.push(start);

  /* Target pruning, loosened: anything reached later than the best known
     arrival plus ALTERNATIVE_SLACK_MIN cannot become a journey worth
     showing. Strict pruning (no slack) is enough for the single fastest
     trip, but it also discarded the "other line, 5 minutes later, from the
     next stop" alternatives that passengers pick between. */
  const targetBound = (): number => {
    let bound = Infinity;
    for (const [key, walk] of targets) {
      const time = best.get(key);
      if (time !== undefined) bound = Math.min(bound, time + (walk?.minutes ?? 0));
    }
    return bound + ALTERNATIVE_SLACK_MIN;
  };

  let marked = new Set(start.keys());

  for (let round = 1; round < MAX_ROUNDS && marked.size; round++) {
    const improved = new Map<string, Label>();
    rounds.push(improved);

    // Each line touching a stop improved last round, from its first such stop.
    const queue = new Map<number, number>();
    for (const key of marked) {
      for (const patternIndex of network.patternsByStop.get(key) ?? []) {
        const index = network.patterns[patternIndex].stopKeys.indexOf(key);
        if (index < 0) continue;
        const queued = queue.get(patternIndex);
        if (queued === undefined || index < queued) queue.set(patternIndex, index);
      }
    }

    let bound = targetBound();
    for (const [patternIndex, firstIndex] of queue) {
      const pattern = network.patterns[patternIndex];
      const last = pattern.stopKeys.length - 1;
      let tripIndex = -1;
      let boardIndex = -1;

      for (let i = firstIndex; i <= last; i++) {
        const key = pattern.stopKeys[i];
        const trip = tripIndex >= 0 ? pattern.trips[tripIndex] : undefined;

        if (trip) {
          const arrival = trip.start + trip.offsets[i];
          if (arrival < Math.min(best.get(key) ?? Infinity, bound)) {
            improved.set(key, {
              time: arrival,
              via: {
                kind: "ride",
                patternIndex,
                boardKey: pattern.stopKeys[boardIndex],
                boardTime: trip.start + trip.offsets[boardIndex],
                tripIndex,
                boardIndex,
                alightIndex: i
              }
            });
            best.set(key, arrival);
            if (targets.has(key)) bound = targetBound();
          }
        }

        // Could someone already here (one ride fewer) catch an earlier trip?
        if (i === last) continue;
        const here = labelAt(round - 1, key);
        if (!here) continue;
        // Stepping off one vehicle onto another here takes a moment.
        const ready = here.time + (here.via?.kind === "ride" ? SAME_STOP_CHANGE_MIN : 0);
        if (trip && ready > trip.start + trip.offsets[i]) continue;
        const candidate = earliestTrip(pattern, i, ready);
        if (candidate < 0) continue;
        const candidateDeparture = pattern.trips[candidate].start + pattern.trips[candidate].offsets[i];
        if (!trip || candidateDeparture < trip.start + trip.offsets[i]) {
          tripIndex = candidate;
          boardIndex = i;
        }
      }
    }

    /* Then walk on from stops reached by riding. Up to two walks may chain:
       the transfer links are not transitively closed, and some interchanges
       need two (bus stop -> station entrance -> the other line's platform,
       which carries the station's name but sits beyond walking range of the
       bus stop). Every hop already carries the interchange penalty. */
    let frontier = [...improved.keys()];
    for (let hops = 0; hops < 2 && frontier.length; hops++) {
      const next: string[] = [];
      for (const key of frontier) {
        const label = improved.get(key);
        if (!label) continue;
        for (const hop of network.transfers.get(key) ?? []) {
          const arrival = label.time + hop.minutes;
          if (arrival < Math.min(best.get(hop.key) ?? Infinity, bound)) {
            improved.set(hop.key, {
              time: arrival,
              via: { kind: "walk", fromKey: key, meters: hop.meters, minutes: hop.minutes }
            });
            best.set(hop.key, arrival);
            next.push(hop.key);
            if (targets.has(hop.key)) bound = targetBound();
          }
        }
      }
      frontier = next;
    }

    marked = new Set(improved.keys());
  }

  // One candidate per destination stop per round that improved it.
  const originWalks = new Map(origins.map((origin) => [origin.stop.key, origin]));
  const journeys: Journey[] = [];
  for (let round = 1; round < rounds.length; round++) {
    for (const [key, finalWalk] of targets) {
      if (!rounds[round].has(key)) continue;
      const journey = reconstruct(network, labelAt, round, key, departAfter, request, finalWalk, originWalks);
      if (journey) journeys.push(journey);
    }
  }
  return journeys;
}

/* Fastest first, but a journey with fewer changes that no other option beats
   on both arrival and changes is always kept among the results, so "one bus,
   6 minutes later" is not crowded out by three near-identical two-change
   trips. The remaining places go to the next-earliest arrivals. */
function rankJourneys(journeys: Journey[], limit: number): Journey[] {
  const end = (journey: Journey) => absTimes.get(journey)?.end ?? toMinutes(journey.arrival);
  const byArrival = (a: Journey, b: Journey) =>
    end(a) - end(b) ||
    a.totalMinutes - b.totalMinutes ||
    a.transfers - b.transfers ||
    a.walkMeters - b.walkMeters;
  const sorted = dedupe([...journeys].sort(byArrival));

  const pareto = sorted.filter(
    (journey) =>
      !sorted.some(
        (other) =>
          other !== journey &&
          end(other) <= end(journey) &&
          other.transfers <= journey.transfers &&
          (end(other) < end(journey) || other.transfers < journey.transfers)
      )
  );

  const picked = pareto.slice(0, limit);
  for (const journey of sorted) {
    if (picked.length >= limit) break;
    if (!picked.includes(journey)) picked.push(journey);
  }
  return picked.sort(byArrival);
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function dedupe(journeys: Journey[]): Journey[] {
  const seen = new Set<string>();
  return journeys.filter((journey) => {
    const signature = journey.legs
      .map((leg) => (leg.kind === "ride" ? `${leg.routeId}@${leg.from.stopId}>${leg.to.stopId}` : "w"))
      .join("|");
    if (seen.has(signature)) {
      return false;
    }
    seen.add(signature);
    return true;
  });
}

function nearbyStops(
  network: Network,
  lat: number,
  lon: number,
  radius: number
): { stop: StopRef; meters: number; minutes: number }[] {
  const found: { stop: StopRef; meters: number; minutes: number }[] = [];

  for (const stop of network.stops.values()) {
    if (!network.patternsByStop.has(stop.key)) {
      continue;
    }
    const meters = haversineMeters(lat, lon, stop.lat, stop.lon);
    if (meters <= radius) {
      found.push({
        stop,
        meters: Math.round(meters),
        minutes: Math.max(0, Math.round(meters / WALK_SPEED_M_PER_MIN))
      });
    }
  }

  found.sort((a, b) => a.meters - b.meters);

  /* Twelve nearest is right for buses but starved rail in dense cores:
     around Raffles Place, 82 stops sit within reach and the 12 closest are
     all bus poles — the MRT station 61 m away never became an origin, so no
     rail journey could begin. Rail stops are few and high-value; keep every
     one in range alongside the nearest dozen. */
  const picked = found.slice(0, 12);
  const have = new Set(picked.map((entry) => entry.stop.key));
  for (const entry of found) {
    if (picked.length >= 24) break;
    if (FEEDS[entry.stop.feed].mode === "rail" && !have.has(entry.stop.key)) {
      picked.push(entry);
      have.add(entry.stop.key);
    }
  }
  return picked;
}

/** Destination stops, each with the walk from it to the requested point. */
function resolveTargets(
  network: Network,
  to: PlanRequest["to"]
): Map<string, { meters: number; minutes: number } | null> {
  const targets = new Map<string, { meters: number; minutes: number } | null>();

  if ("stopKey" in to) {
    const stop = network.stops.get(to.stopKey);
    if (stop) {
      targets.set(stop.key, null);
      // Sibling platforms of the same station are equally good arrivals.
      for (const hop of network.transfers.get(stop.key) ?? []) {
        const other = network.stops.get(hop.key);
        if (other && normalizeName(other.name) === normalizeName(stop.name)) {
          targets.set(other.key, { meters: hop.meters, minutes: hop.minutes });
        }
      }
    }
    return targets;
  }

  for (const entry of nearbyStops(network, to.lat, to.lon, MAX_ORIGIN_WALK_M)) {
    targets.set(entry.stop.key, { meters: entry.meters, minutes: entry.minutes });
  }
  return targets;
}

/* Start and end of each journey in minutes past service-day midnight. The
   HH:MM strings wrap at midnight, so ranking a 23:50 against a 00:10 arrival
   by string got it backwards; these keep the order honest without adding
   fields to the API response. */
const absTimes = new WeakMap<Journey, { start: number; end: number }>();

type Step =
  | { kind: "origin"; key: string; meters: number; minutes: number }
  | { kind: "walk"; fromKey: string; toKey: string; meters: number; minutes: number }
  | {
      kind: "ride";
      patternIndex: number;
      tripIndex: number;
      boardKey: string;
      alightKey: string;
      boardIndex: number;
      alightIndex: number;
    };

function reconstruct(
  network: Network,
  labelAt: (round: number, key: string) => Label | undefined,
  finalRound: number,
  destinationKey: string,
  departAfter: number,
  request: PlanRequest,
  finalWalk: { meters: number; minutes: number } | null,
  originWalks: Map<string, { meters: number; minutes: number }>
): Journey | null {
  /* Walk the labels back from the destination. A ride came from the round
     before (one ride fewer); a transfer walk belongs to the same round as the
     ride that preceded it. Steps collect destination-first. */
  const steps: Step[] = [];
  let key = destinationKey;
  let round = finalRound;
  let guard = 0;

  while (guard++ < 40) {
    const label = labelAt(round, key);
    if (!label?.via) return null;

    if (label.via.kind === "walk") {
      if (label.via.fromKey === "__origin__") {
        steps.push({ kind: "origin", key, meters: label.via.meters, minutes: label.via.minutes });
        break;
      }
      steps.push({ kind: "walk", fromKey: label.via.fromKey, toKey: key, meters: label.via.meters, minutes: label.via.minutes });
      key = label.via.fromKey;
      continue;
    }

    const { patternIndex, tripIndex, boardKey, boardIndex, alightIndex } = label.via;
    if (boardIndex < 0 || alightIndex <= boardIndex) return null;
    steps.push({ kind: "ride", patternIndex, tripIndex, boardKey, alightKey: key, boardIndex, alightIndex });
    key = boardKey;
    round -= 1;
  }

  if (steps[steps.length - 1]?.kind !== "origin" || !steps.some((step) => step.kind === "ride")) {
    return null;
  }

  /* The forward search answers "when can I arrive"; it boards the FIRST trip
     that can be caught, even when a later one still makes the same
     connection, which leaves the passenger waiting at an interchange. Going
     back from the arrival, each ride moves to the latest trip that still
     makes the next step (Raptor's backward pass, applied per itinerary). */
  let deadline = labelAt(finalRound, destinationKey)!.time;
  let nextIsRide = false;
  for (const step of steps) {
    if (step.kind === "walk") {
      deadline -= step.minutes;
    } else if (step.kind === "ride") {
      if (nextIsRide) deadline -= SAME_STOP_CHANGE_MIN;
      const pattern = network.patterns[step.patternIndex];
      let chosen = step.tripIndex;
      let chosenDeparture = pattern.trips[chosen].start + pattern.trips[chosen].offsets[step.boardIndex];
      for (let j = step.tripIndex + 1; j < pattern.trips.length; j++) {
        const trip = pattern.trips[j];
        if (trip.start > deadline) break; // trips are ordered by start
        const departure = trip.start + trip.offsets[step.boardIndex];
        if (trip.start + trip.offsets[step.alightIndex] <= deadline && departure > chosenDeparture) {
          chosen = j;
          chosenDeparture = departure;
        }
      }
      step.tripIndex = chosen;
      deadline = chosenDeparture;
    }
    nextIsRide = step.kind === "ride";
  }

  /* The first line usually passes several stops within walking distance, and
     the search boards wherever it reached the line first — often a stop
     further back, with a longer walk to catch the very same bus. Pick the
     origin stop (and trip) that lets the passenger leave latest and still
     make the second step; on a tie, the shorter walk. */
  const origin = steps[steps.length - 1] as Extract<Step, { kind: "origin" }>;
  const firstStep = steps[steps.length - 2];
  if (firstStep?.kind === "ride") {
    const pattern = network.patterns[firstStep.patternIndex];
    const alightTrip = pattern.trips[firstStep.tripIndex];
    const mustArrive = alightTrip.start + alightTrip.offsets[firstStep.alightIndex];
    let bestLeave = alightTrip.start + alightTrip.offsets[firstStep.boardIndex] - origin.minutes;
    let bestWalk = origin.meters;
    for (let i = 0; i < firstStep.alightIndex; i++) {
      const walk = originWalks.get(pattern.stopKeys[i]);
      if (!walk) continue;
      const firstCatchable = earliestTrip(pattern, i, departAfter + walk.minutes);
      if (firstCatchable < 0) continue;
      for (let j = firstCatchable; j < pattern.trips.length; j++) {
        const trip = pattern.trips[j];
        if (trip.start > mustArrive) break;
        const departure = trip.start + trip.offsets[i];
        if (departure < departAfter + walk.minutes || trip.start + trip.offsets[firstStep.alightIndex] > mustArrive) continue;
        const leave = departure - walk.minutes;
        if (leave > bestLeave || (leave === bestLeave && walk.meters < bestWalk)) {
          bestLeave = leave;
          bestWalk = walk.meters;
          firstStep.tripIndex = j;
          firstStep.boardIndex = i;
          firstStep.boardKey = pattern.stopKeys[i];
          origin.key = pattern.stopKeys[i];
          origin.meters = walk.meters;
          origin.minutes = walk.minutes;
        }
      }
    }
  }

  const legs: (WalkLeg | RideLeg)[] = [];
  for (const step of [...steps].reverse()) {
    if (step.kind === "origin") {
      legs.push({
        kind: "walk",
        from: { name: request.from.name ?? "Your location", lat: request.from.lat, lon: request.from.lon },
        to: network.stops.get(step.key)!,
        meters: step.meters,
        minutes: step.minutes
      });
      continue;
    }
    if (step.kind === "walk") {
      legs.push({
        kind: "walk",
        from: network.stops.get(step.fromKey)!,
        to: network.stops.get(step.toKey)!,
        meters: step.meters,
        minutes: step.minutes
      });
      continue;
    }

    const pattern = network.patterns[step.patternIndex];
    const trip = pattern.trips[step.tripIndex];
    const { boardIndex, alightIndex } = step;
    legs.push({
      kind: "ride",
      feed: pattern.feed,
      mode: pattern.mode,
      routeId: pattern.routeId,
      routeName: pattern.routeName,
      routeColor: pattern.routeColor,
      headsign: pattern.headsign,
      directionId: pattern.directionId,
      from: network.stops.get(step.boardKey)!,
      to: network.stops.get(step.alightKey)!,
      departure: formatMinutes(trip.start + trip.offsets[boardIndex]),
      arrival: formatMinutes(trip.start + trip.offsets[alightIndex]),
      minutes: Math.round(trip.offsets[alightIndex] - trip.offsets[boardIndex]),
      stopCount: alightIndex - boardIndex,
      intermediate: pattern.stopKeys
        .slice(boardIndex + 1, alightIndex)
        .map((stop) => network.stops.get(stop)?.name ?? stop),
      path: pattern.stopKeys
        .slice(boardIndex, alightIndex + 1)
        .map((stopKeyAtIndex, offset) => {
          const stop = network.stops.get(stopKeyAtIndex);
          if (!stop) {
            return null;
          }
          return {
            stopId: stop.stopId,
            name: stop.name,
            lat: stop.lat,
            lon: stop.lon,
            time: formatMinutes(trip.start + trip.offsets[boardIndex + offset])
          };
        })
        .filter(
          (
            entry
          ): entry is { stopId: string; name: string; lat: number; lon: number; time: string } =>
            Boolean(entry)
        )
    });
  }

  if (finalWalk) {
    legs.push({
      kind: "walk",
      from: network.stops.get(destinationKey)!,
      to:
        "stopKey" in request.to
          ? network.stops.get(request.to.stopKey)!
          : { name: request.to.name ?? "Destination", lat: request.to.lat, lon: request.to.lon },
      meters: finalWalk.meters,
      minutes: finalWalk.minutes
    });
  }

  // Times come from the trips actually chosen, after the backward pass.
  const rideSteps = steps.filter((step): step is Extract<Step, { kind: "ride" }> => step.kind === "ride");
  const lastRide = rideSteps[0];
  const firstRide = rideSteps[rideSteps.length - 1];
  const lastTrip = network.patterns[lastRide.patternIndex].trips[lastRide.tripIndex];
  const firstTrip = network.patterns[firstRide.patternIndex].trips[firstRide.tripIndex];
  let arrivalMinutes = lastTrip.start + lastTrip.offsets[lastRide.alightIndex];
  for (const step of steps) {
    if (step.kind === "ride") break;
    if (step.kind === "walk") arrivalMinutes += step.minutes;
  }
  arrivalMinutes += finalWalk?.minutes ?? 0;
  const startMinutes = Math.max(
    departAfter,
    firstTrip.start + firstTrip.offsets[firstRide.boardIndex] - origin.minutes
  );

  const journey: Journey = {
    departure: formatMinutes(startMinutes),
    arrival: formatMinutes(arrivalMinutes),
    totalMinutes: Math.round(arrivalMinutes - startMinutes),
    transfers: Math.max(0, rideSteps.length - 1),
    walkMeters: legs.reduce((sum, leg) => sum + (leg.kind === "walk" ? leg.meters : 0), 0),
    legs
  };
  // Whole minutes, as displayed: trips timed to the second must not split a tie.
  absTimes.set(journey, { start: Math.round(startMinutes), end: Math.round(arrivalMinutes) });
  return journey;
}

export type NearbyDeparture = {
  feed: FeedId;
  routeId: string;
  route: string;
  headsign?: string;
  mode: "bus" | "rail";
  minutes: number;
};

export type NearbyStop = {
  key: string;
  feed: FeedId;
  stopId: string;
  name: string;
  lat: number;
  lon: number;
  meters: number;
  departures: NearbyDeparture[];
};

/** The commuter's opening question: what leaves near me, and when. Nearest
    served stops with their next scheduled departures over the next hour and a
    half, soonest first, at most two per route so one frequent service cannot
    drown out the list. */
export async function nearbyDepartures(
  lat: number,
  lon: number,
  feeds: FeedId[],
  limit = 6
): Promise<NearbyStop[]> {
  const network = await getNetwork(feeds);
  const now = networkClock(network).minutes;

  const candidates: { stop: StopRef; meters: number }[] = [];
  for (const stop of network.stops.values()) {
    if (!network.patternsByStop.has(stop.key)) {
      continue;
    }
    const meters = haversineMeters(lat, lon, stop.lat, stop.lon);
    if (meters <= 1200) {
      candidates.push({ stop, meters });
    }
  }
  candidates.sort((a, b) => a.meters - b.meters);

  const result: NearbyStop[] = [];
  for (const { stop, meters } of candidates.slice(0, limit * 3)) {
    const perRoute = new Map<string, number>();
    const departures: NearbyDeparture[] = [];

    for (const patternIndex of network.patternsByStop.get(stop.key) ?? []) {
      const pattern = network.patterns[patternIndex];
      const at = pattern.stopKeys.indexOf(stop.key);
      if (at < 0) continue;
      for (const trip of pattern.trips) {
        const dep = trip.start + trip.offsets[at];
        if (dep < now || dep > now + 90) continue;
        const routeKey = `${pattern.feed}:${pattern.routeId}`;
        const seen = perRoute.get(routeKey) ?? 0;
        if (seen >= 2) continue;
        perRoute.set(routeKey, seen + 1);
        departures.push({
          feed: pattern.feed,
          routeId: pattern.routeId,
          route: pattern.routeName,
          headsign: pattern.headsign,
          mode: pattern.mode,
          minutes: dep - now
        });
      }
    }

    if (!departures.length) continue;
    departures.sort((a, b) => a.minutes - b.minutes);
    result.push({
      key: stop.key,
      feed: stop.feed,
      stopId: stop.stopId,
      name: stop.name,
      lat: stop.lat,
      lon: stop.lon,
      meters: Math.round(meters),
      departures: departures.slice(0, 6)
    });
    if (result.length >= limit) break;
  }

  return result;
}

export type StopRouteDeparture = {
  feed: FeedId;
  routeId: string;
  route: string;
  routeColor?: string;
  headsign?: string;
  directionId?: string;
  /** Where this actually goes. Most Malaysian feeds ship no trip_headsign, so
      it falls back to the pattern's final stop — the honest answer, and the one
      that keeps two directions of the same route apart on screen. */
  towards: string;
  mode: "bus" | "rail";
  /** Minutes from now, ascending. Empty means it serves the stop but has
      nothing left today — worth showing, because "no more buses" is an answer
      the commuter needs as much as "4 minutes". */
  times: number[];
  /** A live vehicle of this route is approaching the stop right now. */
  live: boolean;
};

export type StopBoard = {
  stop: StopRef;
  routes: StopRouteDeparture[];
};

/** Everything that calls at one stop. `nearbyDepartures` deliberately caps
    itself at two departures per route so a frequent service cannot drown the
    list, which makes it the wrong answer for "what can I catch from HERE" —
    this is the full board, one entry per route and direction. */
export async function stopBoard(
  key: string,
  feeds: FeedId[],
  horizonMinutes = 120
): Promise<StopBoard | null> {
  const network = await getNetwork(feeds);
  const stop = network.stops.get(key);
  if (!stop) {
    return null;
  }

  const now = networkClock(network).minutes;
  const byRoute = new Map<string, StopRouteDeparture>();

  for (const patternIndex of network.patternsByStop.get(key) ?? []) {
    const pattern = network.patterns[patternIndex];
    const at = pattern.stopKeys.indexOf(key);
    if (at < 0) continue;

    /* Direction is part of the identity: "towards Gombak" and "towards Putra
       Heights" are the same route but not the same thing to stand and wait for.

       Grouping on DESTINATION rather than direction_id matters: several feeds
       express one direction as a handful of patterns, which grouped by id
       produced rows that were indistinguishable on screen — the same route and
       the same terminus listed four times, looking like a bug. */
    const last = pattern.stopKeys[pattern.stopKeys.length - 1];
    /* Rapid Rail writes headsigns as "From Gombak to Putra Heights". Prefixed
       with an arrow that reads "-> From Gombak To Putra Heights", which names
       the wrong end first. Only the part after "to" is the destination. */
    const raw = pattern.headsign ?? network.stops.get(last)?.name ?? pattern.routeName;
    const towards = raw.replace(/^\s*from\s+.+?\s+to\s+/i, "").trim() || raw;
    const id = `${pattern.feed}:${pattern.routeId}:${towards}`;
    let entry = byRoute.get(id);
    if (!entry) {
      entry = {
        feed: pattern.feed,
        routeId: pattern.routeId,
        route: pattern.routeName,
        routeColor: pattern.routeColor,
        headsign: pattern.headsign,
        directionId: pattern.directionId,
        towards,
        mode: pattern.mode,
        times: [],
        live: false
      };
      byRoute.set(id, entry);
    }

    for (const trip of pattern.trips) {
      const dep = trip.start + trip.offsets[at];
      if (dep < now || dep > now + horizonMinutes) continue;
      entry.times.push(dep - now);
    }
  }

  const routes = [...byRoute.values()];
  for (const entry of routes) {
    /* Merged patterns can publish the same minute twice; "8 min · 8 min" reads
       as a fault rather than as two vehicles. */
    entry.times = [...new Set(entry.times)].sort((a, b) => a - b).slice(0, 4);
  }

  // Live-green: which serving routes have a vehicle approaching this stop now.
  const live = await liveRoutesForStop(stop, network.patternsByStop.get(key) ?? [], network);
  for (const entry of routes) {
    if (live.has(entry.routeId) || live.has(entry.route)) entry.live = true;
  }

  /* Soonest first; routes with nothing left sink to the bottom rather than
     vanishing, and rail outranks bus on a tie the way the search does. */
  routes.sort(
    (a, b) =>
      (a.times[0] ?? Infinity) - (b.times[0] ?? Infinity) ||
      Number(a.mode === "bus") - Number(b.mode === "bus") ||
      a.route.localeCompare(b.route, undefined, { numeric: true })
  );

  return { stop, routes };
}

/* Each stop's search words, built once per network rather than per keystroke.
   One doc per spelling: the name, then any names the feed's translations.txt
   gives (English, kana reading…), then romaji of kana among them — so
   "Shinjuku" finds 新宿 when the feed says so. The best spelling scores. */
const stopDocs = new WeakMap<Network, Map<string, SearchDoc[]>>();

function stopDocsFor(network: Network): Map<string, SearchDoc[]> {
  let docs = stopDocs.get(network);
  if (!docs) {
    docs = new Map();
    for (const stop of network.stops.values()) {
      if (network.patternsByStop.has(stop.key)) {
        docs.set(stop.key, makeDocs(stop.name, network.altNames.get(stop.key)));
      }
    }
    stopDocs.set(network, docs);
  }
  return docs;
}

/** Free-text stop lookup, for choosing a destination by name. Word order,
    signage abbreviations and small typos are forgiven (see search.ts); `near`
    breaks ties toward where the passenger is looking, so of two stops called
    "Jalan Ampang" the one on screen is the one offered. */
export async function searchStops(
  query: string,
  feeds: FeedId[],
  limit = 8,
  near?: { lat: number; lon: number }
): Promise<StopRef[]> {
  const network = await getNetwork(feeds);
  const variants = queryVariants(query);
  if (!variants.length) {
    return [];
  }

  const scored: { stop: StopRef; score: number; meters: number }[] = [];
  for (const [key, docs] of stopDocsFor(network)) {
    let score = 0;
    for (const queryWords of variants) score = Math.max(score, scoreDocs(queryWords, docs));
    if (score > 0) {
      const stop = network.stops.get(key)!;
      const meters = near ? haversineMeters(near.lat, near.lon, stop.lat, stop.lon) : 0;
      scored.push({ stop, score, meters });
    }
  }

  /* A search for "Pasar Seni" means the station, not one of eight bus platforms
     that share the name, so rail outranks bus and a plainer name outranks a
     decorated one ("PASAR SENI" over "KL2212 PASAR SENI (PLATFORM D1 - D6)").
     Scores are bucketed so that rail-over-bus still decides between names that
     match about equally well. */
  scored.sort(
    (a, b) =>
      Math.round(b.score / 3) - Math.round(a.score / 3) ||
      Number(FEEDS[a.stop.feed].mode === "bus") - Number(FEEDS[b.stop.feed].mode === "bus") ||
      a.meters - b.meters ||
      a.stop.name.length - b.stop.name.length ||
      a.stop.name.localeCompare(b.stop.name)
  );

  // One entry per station, not one per platform — but never across countries:
  // KTM's TANAH MERAH in Kelantan must not swallow Singapore's Tanah Merah.
  const seen = new Set<string>();
  const result: StopRef[] = [];
  for (const entry of scored) {
    const region = entry.stop.feed.startsWith("sg") ? "sg" : "my";
    const dedupeKey = `${region}|${normalizeName(entry.stop.name)}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    result.push(entry.stop);
    if (result.length >= limit) {
      break;
    }
  }

  return result;
}

/* ------------------------------------------------------------------------- */
/* All-network stop browsing: every served stop on the map, tap for its      */
/* timetable and a live-green flag when a vehicle is actually approaching.    */
/* ------------------------------------------------------------------------- */
import { getVehiclePositions } from "./gtfsRealtime.js";
import { getSgStopArrivals } from "./sg/vehicles.js";

export type MapStop = { key: string; feed: FeedId; stopId: string; name: string; lat: number; lon: number; mode: "bus" | "rail" };

/** Served stops inside a viewport box, capped. Only served stops (something
    departs from them) so the map isn't littered with disused points. */
export async function stopsInBounds(
  feeds: FeedId[],
  box: { minLat: number; minLon: number; maxLat: number; maxLon: number },
  limit = 700
): Promise<MapStop[]> {
  const network = await getNetwork(feeds);
  const out: MapStop[] = [];
  for (const stop of network.stops.values()) {
    if (stop.lat < box.minLat || stop.lat > box.maxLat || stop.lon < box.minLon || stop.lon > box.maxLon) continue;
    const patterns = network.patternsByStop.get(stop.key);
    if (!patterns?.length) continue;
    out.push({
      key: stop.key,
      feed: stop.feed,
      stopId: stop.stopId,
      name: stop.name,
      lat: stop.lat,
      lon: stop.lon,
      mode: network.patterns[patterns[0]].mode
    });
    if (out.length >= limit) break;
  }
  return out;
}

/* Which serving routes have a live vehicle bearing down on this stop. SG buses
   use LTA's per-stop arrival feed (real monitored flag); MY feeds with
   positions are checked by proximity; rail has no positions so stays empty. */
async function liveRoutesForStop(stop: StopRef, patternIdx: number[], network: Network): Promise<Set<string>> {
  const live = new Set<string>();
  if (stop.feed === "sg-bus") {
    try {
      for (const svc of await getSgStopArrivals(stop.stopId)) {
        if (svc.etas[0]?.monitored) live.add(svc.service);
      }
    } catch {
      /* live optional */
    }
    return live;
  }
  const servingRouteIds = new Set(patternIdx.map((i) => network.patterns[i].routeId));
  if (!servingRouteIds.size) return live;
  try {
    const vehicles = await getVehiclePositions(stop.feed, await getStaticFeed(stop.feed).catch(() => undefined));
    for (const v of vehicles) {
      if (v.routeId && servingRouteIds.has(v.routeId) &&
          haversineMeters(v.position.lat, v.position.lon, stop.lat, stop.lon) <= 2000) {
        live.add(v.routeId);
      }
    }
  } catch {
    /* no realtime for this feed */
  }
  return live;
}

/* ------------------------------------------------------------------------- */
/* Interchanges: what else stops here, or a short walk away. Route pages use  */
/* it for "change here for KJL" — the same walk links the planner trusts.     */
/* ------------------------------------------------------------------------- */
export type StopConnection = {
  feed: FeedId;
  routeId: string;
  mode: "bus" | "rail";
  /** 0 when it serves the very same stop. */
  walkMeters: number;
};

const CONNECTION_WALK_M = 500;

export async function stopConnections(
  feedIds: FeedId[],
  stopKeys: string[],
  exclude: { feed: FeedId; routeId: string }
): Promise<Map<string, StopConnection[]>> {
  const network = await getNetwork(feedIds);
  const result = new Map<string, StopConnection[]>();
  for (const key of stopKeys) {
    const nearby = [{ key, meters: 0 }, ...(network.transfers.get(key) ?? []).filter((hop) => hop.meters <= CONNECTION_WALK_M)];
    const found = new Map<string, StopConnection>();
    for (const spot of nearby) {
      for (const index of network.patternsByStop.get(spot.key) ?? []) {
        const pattern = network.patterns[index];
        if (pattern.feed === exclude.feed && pattern.routeId === exclude.routeId) continue;
        const id = `${pattern.feed}:${pattern.routeId}`;
        const known = found.get(id);
        if (!known || spot.meters < known.walkMeters) {
          found.set(id, { feed: pattern.feed, routeId: pattern.routeId, mode: pattern.mode, walkMeters: Math.round(spot.meters) });
        }
      }
    }
    result.set(
      key,
      [...found.values()].sort((a, b) => Number(a.mode === "bus") - Number(b.mode === "bus") || a.walkMeters - b.walkMeters)
    );
  }
  return result;
}
