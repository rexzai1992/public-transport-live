/* Live buses must land on their route even when the live feed's route code
   differs from the timetable's. Prasarana's MRT feeder timetable numbers
   routes ("30000186", code T155 in route_long_name) while its live feed says
   "T155 Outbound". Fixture is a tiny made-up feed. Run: npm test */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routeMatchKeys, vehicleOnRoute } from "../src/gtfsStatic.js";
import type { GtfsRoute, GtfsTrip, StaticGtfsFeed } from "../src/types.js";

const t155: GtfsRoute = { routeId: "30000186", shortName: "", longName: "T155" };
const t104: GtfsRoute = { routeId: "30000044", shortName: "", longName: "T104" };
const trips = new Map<string, GtfsTrip>([
  ["261030030133S7", { routeId: "30000186", tripId: "261030030133S7" }],
  ["261030030019S13", { routeId: "30000044", tripId: "261030030019S13" }]
]);
const feed = { routes: new Map([[t155.routeId, t155], [t104.routeId, t104]]), trips } as unknown as StaticGtfsFeed;

describe("vehicleOnRoute", () => {
  it("matches on the route code when it agrees", () => {
    assert.equal(vehicleOnRoute(feed, { routeId: "T104", tripId: "unknown" }, t104, routeMatchKeys(t104)), true);
  });

  it("falls back to the timetable trip when the live code differs (T155 Outbound)", () => {
    assert.equal(vehicleOnRoute(feed, { routeId: "T155 Outbound", tripId: "261030030133S7" }, t155, routeMatchKeys(t155)), true);
  });

  it("does not put a bus on another route's view", () => {
    assert.equal(vehicleOnRoute(feed, { routeId: "T155 Outbound", tripId: "261030030133S7" }, t104, routeMatchKeys(t104)), false);
  });

  it("stays unmatched when neither the code nor the trip is known", () => {
    assert.equal(vehicleOnRoute(feed, { routeId: "T111B", tripId: "261127030720S2" }, t155, routeMatchKeys(t155)), false);
  });
});
