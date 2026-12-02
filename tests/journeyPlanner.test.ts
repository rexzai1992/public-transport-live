/* Journey planner (RAPTOR) on small hand-built networks, no feeds or network
   access. Stops sit on a north-south line; 0.01° of latitude is ~1.1 km, so
   stops 0.02° apart are out of walking range of each other. Run: npm test */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planOnNetwork, type JourneyNetwork, type Journey } from "../src/journey.js";

const FEED = "rapid-bus-kl" as const;
const LON = 101.7;

type StopSpec = { id: string; lat: number };
type LineSpec = { id: string; stops: string[]; trips: string[][] };

const hm = (value: string) => {
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
};

function network(stopSpecs: StopSpec[], lines: LineSpec[]): JourneyNetwork {
  const stops = new Map(
    stopSpecs.map((stop) => [
      `${FEED}:${stop.id}`,
      { key: `${FEED}:${stop.id}`, feed: FEED, stopId: stop.id, name: `Stop ${stop.id}`, lat: stop.lat, lon: LON }
    ])
  );
  const patterns = lines.map((line) => ({
    feed: FEED,
    routeId: line.id,
    routeName: line.id,
    mode: "bus" as const,
    stopKeys: line.stops.map((id) => `${FEED}:${id}`),
    trips: line.trips
      .map((times) => ({ start: hm(times[0]), offsets: times.map((time) => hm(time) - hm(times[0])) }))
      .sort((a, b) => a.start - b.start)
  }));
  const patternsByStop = new Map<string, number[]>();
  patterns.forEach((pattern, index) => {
    for (const key of pattern.stopKeys) patternsByStop.set(key, [...(patternsByStop.get(key) ?? []), index]);
  });
  return {
    builtAt: Date.now(),
    timeZone: "Asia/Kuala_Lumpur",
    serviceDay: "2026-12-02",
    stops,
    altNames: new Map(),
    patterns,
    patternsByStop,
    transfers: new Map()
  };
}

const at = (lat: number) => ({ lat, lon: LON });
const rides = (journey: Journey) =>
  journey.legs.flatMap((leg) => (leg.kind === "ride" ? [`${leg.routeId}@${leg.from.stopId} ${leg.departure}`] : []));

describe("journey planner", () => {
  it("catches an earlier bus at a later stop on the same line", () => {
    /* A is at the passenger's feet; B is 800 m (10 min) further along the
       line. The 09:58 bus has left A but reaches B at 10:12 — the old scan
       only boarded at A and offered the 10:20 bus, arriving 22 min later. */
    const net = network(
      [{ id: "A", lat: 3.1 }, { id: "B", lat: 3.1072 }, { id: "D", lat: 3.2 }],
      [{ id: "L1", stops: ["A", "B", "D"], trips: [["09:58", "10:12", "10:30"], ["10:20", "10:34", "10:52"]] }]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { stopKey: `${FEED}:D` }, feeds: [FEED] }, hm("10:00"));
    assert.equal(plan.journeys[0].arrival, "10:30");
    assert.deepEqual(rides(plan.journeys[0]), ["L1@B 10:12"]);
  });

  it("keeps a slower direct option that has fewer changes", () => {
    /* Fastest: X1 then Z1 (one change, 10:40). Next fastest: X2 then Z2
       (one change, 10:45). Direct D1 arrives 10:50. With two results, the
       direct bus must survive: nothing beats it on both time and changes. */
    const net = network(
      [
        { id: "O", lat: 3.1 },
        { id: "M1", lat: 3.13 },
        { id: "M2", lat: 3.16 },
        { id: "T1", lat: 3.3 },
        { id: "T2", lat: 3.3027 }
      ],
      [
        { id: "X1", stops: ["O", "M1"], trips: [["10:05", "10:10"]] },
        { id: "Z1", stops: ["M1", "T1"], trips: [["10:15", "10:40"]] },
        { id: "X2", stops: ["O", "M2"], trips: [["10:05", "10:12"]] },
        { id: "Z2", stops: ["M2", "T2"], trips: [["10:20", "10:45"]] },
        { id: "D1", stops: ["O", "T1"], trips: [["10:06", "10:50"]] }
      ]
    );
    const plan = planOnNetwork(
      net,
      { from: at(3.1), to: { lat: 3.3, lon: LON }, feeds: [FEED], maxResults: 2 },
      hm("10:00")
    );
    assert.deepEqual(
      plan.journeys.map((journey) => [journey.arrival, journey.transfers]),
      [["10:40", 1], ["10:50", 0]]
    );
  });

  it("leaves as late as still makes the same connection", () => {
    /* Feeder buses every 10 min (4 min ride); the only onward train is at
       10:58. The earliest bus (10:05) and the latest that connects (10:45)
       give the same arrival: the itinerary must use the 10:45, not wait. */
    const net = network(
      [{ id: "O", lat: 3.1 }, { id: "S", lat: 3.13 }, { id: "D", lat: 3.2 }],
      [
        {
          id: "F",
          stops: ["O", "S"],
          trips: ["10:05", "10:15", "10:25", "10:35", "10:45", "10:55"].map((t) => [t, `${t.slice(0, 3)}${Number(t.slice(3)) + 4}`])
        },
        { id: "R", stops: ["S", "D"], trips: [["10:58", "11:20"]] }
      ]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { stopKey: `${FEED}:D` }, feeds: [FEED] }, hm("10:00"));
    assert.equal(plan.journeys[0].arrival, "11:20");
    assert.deepEqual(rides(plan.journeys[0]), ["F@O 10:45", "R@S 10:58"]);
    assert.equal(plan.journeys[0].totalMinutes, 35);
  });

  it("boards the same bus at the nearest stop, not one further back", () => {
    /* P is 700 m (9 min) back along the line, N is where the passenger
       stands. The same bus passes P at 10:08 and N at 10:11; the search first
       reaches the line at P, but the passenger should board at N. */
    const net = network(
      [{ id: "P", lat: 3.0937 }, { id: "N", lat: 3.1 }, { id: "D", lat: 3.2 }],
      [{ id: "L", stops: ["P", "N", "D"], trips: [["10:08", "10:11", "10:30"]] }]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { stopKey: `${FEED}:D` }, feeds: [FEED] }, hm("09:55"));
    assert.deepEqual(rides(plan.journeys[0]), ["L@N 10:11"]);
    assert.equal(plan.journeys[0].walkMeters, 0);
  });

  it("ranks an after-midnight arrival after a late-evening one", () => {
    /* 23:50 beats 00:10 (minute 1450 of the service day), although "00:10"
       sorts first as text. */
    const net = network(
      [{ id: "O", lat: 3.1 }, { id: "T1", lat: 3.3 }, { id: "T2", lat: 3.3027 }],
      [
        { id: "Late", stops: ["O", "T2"], trips: [["23:30", "24:10"]] },
        { id: "Early", stops: ["O", "T1"], trips: [["23:20", "23:50"]] }
      ]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { lat: 3.3, lon: LON }, feeds: [FEED] }, hm("23:00"));
    assert.equal(plan.journeys[0].arrival, "23:50");
  });

  it("allows time to change vehicles at the same stop", () => {
    /* Bus A reaches S at 10:10. Bus B leaves S at 10:11 (too tight) and
       10:20; the planner must not offer the 1-minute change. */
    const net = network(
      [{ id: "O", lat: 3.1 }, { id: "S", lat: 3.13 }, { id: "D", lat: 3.2 }],
      [
        { id: "A", stops: ["O", "S"], trips: [["10:00", "10:10"]] },
        { id: "B", stops: ["S", "D"], trips: [["10:11", "10:30"], ["10:20", "10:39"]] }
      ]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { stopKey: `${FEED}:D` }, feeds: [FEED] }, hm("09:55"));
    assert.deepEqual(rides(plan.journeys[0]), ["A@O 10:00", "B@S 10:20"]);
    assert.equal(plan.journeys[0].arrival, "10:39");
  });

  it("returns nothing, not an invented trip, when no service runs", () => {
    const net = network(
      [{ id: "O", lat: 3.1 }, { id: "D", lat: 3.2 }],
      [{ id: "L", stops: ["O", "D"], trips: [["08:00", "08:30"]] }]
    );
    const plan = planOnNetwork(net, { from: at(3.1), to: { stopKey: `${FEED}:D` }, feeds: [FEED] }, hm("09:00"));
    assert.deepEqual(plan.journeys, []);
  });
});
