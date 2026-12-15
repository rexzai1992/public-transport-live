/* Speed units are per feed (src/providers/profiles.ts): Malaysian feeds publish
   km/h, while most GTFS-Realtime feeds follow the spec's m/s. */
import { speedToMpsForFeed } from "./providers/profiles.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import {
  type FeedId,
  feedDefinition,
  REALTIME_GTFS_TTL_MS
} from "./config.js";
import { fetchArrayBuffer } from "./http.js";
import { resolveRouteIdForTrip } from "./gtfsStatic.js";
import { getSgBusVehicles } from "./sg/vehicles.js";
import type { StaticGtfsFeed, VehiclePosition } from "./types.js";

type RealtimeCacheEntry = {
  fetchedAt: number;
  vehicles: VehiclePosition[];
};

const realtimeCache = new Map<FeedId, RealtimeCacheEntry>();
const realtimeInFlight = new Map<FeedId, Promise<VehiclePosition[]>>();

/* data.gov.my usually answers in under a second but now and then takes
   5–13 s, and with a 25 s cache the next passenger waited for it: 15% of
   route views took over a second (12–15 Dec 2026). A copy younger than this
   is served at once while a fresh one loads behind it. Each vehicle keeps
   its own timestamp, so the app still marks quiet ones "No signal". */
const REALTIME_STALE_MAX_MS = 2 * 60 * 1000;

export function getRealtimeVehicleUrl(feedId: FeedId): string | null {
  return feedDefinition(feedId).realtimeUrl;
}

export function hasRealtime(feedId: FeedId): boolean {
  return feedDefinition(feedId).realtimeUrl !== null;
}

export async function getVehiclePositions(
  feedId: FeedId,
  staticFeed?: StaticGtfsFeed,
  routeId?: string
): Promise<VehiclePosition[]> {
  /* Singapore has no position feed; buses are reconstructed per route from
     arrival predictions, so the route must be known up front. */
  if (feedId === "sg-bus") {
    return staticFeed ? getSgBusVehicles(staticFeed, routeId) : [];
  }

  const url = getRealtimeVehicleUrl(feedId);
  // Rapid Rail publishes no vehicle positions; there is nothing to fetch.
  if (!url) {
    return [];
  }

  const cached = realtimeCache.get(feedId);
  const age = cached ? Date.now() - cached.fetchedAt : Infinity;
  if (cached && age < REALTIME_GTFS_TTL_MS) {
    return cached.vehicles;
  }

  const refresh = refreshVehiclePositions(feedId, url, staticFeed);
  if (cached && age < REALTIME_STALE_MAX_MS) {
    refresh.catch(() => {
      /* the copy being served stays; the next request tries again */
    });
    return cached.vehicles;
  }
  return refresh;
}

/* One download per feed at a time: passengers who arrive while it runs share it. */
function refreshVehiclePositions(
  feedId: FeedId,
  url: string,
  staticFeed?: StaticGtfsFeed
): Promise<VehiclePosition[]> {
  const running = realtimeInFlight.get(feedId);
  if (running) {
    return running;
  }
  const task = downloadVehiclePositions(feedId, url, staticFeed).finally(() => {
    realtimeInFlight.delete(feedId);
  });
  realtimeInFlight.set(feedId, task);
  return task;
}

async function downloadVehiclePositions(
  feedId: FeedId,
  url: string,
  staticFeed?: StaticGtfsFeed
): Promise<VehiclePosition[]> {
  const buffer = await fetchArrayBuffer(url);
  const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(
    new Uint8Array(buffer)
  );

  const headerSeconds = Number(feed.header.timestamp || 0);

  const vehicles = feed.entity
    .map((entity) => entity.vehicle)
    .filter((vehicle): vehicle is NonNullable<typeof vehicle> => Boolean(vehicle?.position))
    .map((vehicle, index) => {
      const tripId = vehicle.trip?.tripId || undefined;
      const routeId = vehicle.trip?.routeId || (
        staticFeed ? resolveRouteIdForTrip(staticFeed, tripId) : undefined
      );
      const timestampSeconds = plausibleTimestampSeconds(
        Number(vehicle.timestamp || 0),
        headerSeconds
      );

      return {
        id: vehicle.vehicle?.id || vehicle.vehicle?.label || tripId || `vehicle-${index}`,
        label: vehicle.vehicle?.label || undefined,
        routeId: routeId || undefined,
        tripId: tripId || undefined,
        stopId: vehicle.stopId || undefined,
        // Absent, not 0 (due north): Toei trains publish no bearing.
        bearing: hasOwn(vehicle.position, "bearing") ? normalizeNumber(vehicle.position?.bearing) : undefined,
        /* protobuf reads an absent speed as 0; a feed that publishes no speed
           (Nagano) must not show every bus as standing still. */
        speed: hasOwn(vehicle.position, "speed")
          ? speedToMpsForFeed(feedId, normalizeNumber(vehicle.position?.speed))
          : undefined,
        timestamp: timestampSeconds > 0 ? new Date(timestampSeconds * 1000).toISOString() : undefined,
        position: {
          lat: Number(vehicle.position!.latitude),
          lon: Number(vehicle.position!.longitude)
        }
      };
    })
    .filter((vehicle) => {
      return Number.isFinite(vehicle.position.lat) && Number.isFinite(vehicle.position.lon);
    });

  realtimeCache.set(feedId, {
    fetchedAt: Date.now(),
    vehicles
  });

  return vehicles;
}

function hasOwn(value: object | null | undefined, key: string): boolean {
  return value != null && Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeNumber(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/* A few vehicles report a corrupt clock — one KL feeder bus publishes a
   timestamp years in the future, which would read as negative age and so never
   trip the staleness check, leaving a dead vehicle looking permanently fresh.
   Anything outside a sane window falls back to the feed's own header time. */
const FUTURE_TOLERANCE_SECONDS = 5 * 60;
const PAST_TOLERANCE_SECONDS = 24 * 60 * 60;

function plausibleTimestampSeconds(vehicleSeconds: number, headerSeconds: number): number {
  const nowSeconds = Date.now() / 1000;
  const reference = headerSeconds > 0 ? headerSeconds : nowSeconds;

  if (
    vehicleSeconds > 0 &&
    vehicleSeconds - nowSeconds <= FUTURE_TOLERANCE_SECONDS &&
    nowSeconds - vehicleSeconds <= PAST_TOLERANCE_SECONDS
  ) {
    return vehicleSeconds;
  }

  return reference;
}
