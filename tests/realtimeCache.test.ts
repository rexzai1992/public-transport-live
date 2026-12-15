/* Live positions: a slow data.gov.my must not make passengers wait when a
   recent copy exists, and simultaneous requests share one download.
   Fetch and the clock are faked. Run: npm test */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { getVehiclePositions } from "../src/gtfsRealtime.js";

const realFetch = globalThis.fetch;
const realNow = Date.now;
let now = 1_800_000_000_000;

function feedWith(vehicleIds: string[]): ArrayBuffer {
  const bytes = GtfsRealtimeBindings.transit_realtime.FeedMessage.encode({
    header: { gtfsRealtimeVersion: "2.0", timestamp: Math.floor(now / 1000) },
    entity: vehicleIds.map((id) => ({
      id,
      vehicle: {
        vehicle: { id },
        trip: { routeId: "U3000", tripId: `trip-${id}` },
        position: { latitude: 3.14, longitude: 101.69 },
        timestamp: Math.floor(now / 1000)
      }
    }))
  }).finish();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/* Each download answers with the next list of vehicle ids, after `delayMs`. */
function fakeUpstream(lists: string[][], delayMs = 0) {
  let calls = 0;
  globalThis.fetch = (async () => {
    const ids = lists[Math.min(calls, lists.length - 1)];
    calls += 1;
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return new Response(feedWith(ids), { status: 200 });
  }) as typeof fetch;
  return { calls: () => calls };
}

const ids = (list: { id: string }[]) => list.map((v) => v.id);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

describe("live position cache", () => {
  it("serves a recent copy at once and refreshes it behind the scenes", async () => {
    Date.now = () => now;
    const up = fakeUpstream([["A"], ["B"]]);
    assert.deepEqual(ids(await getVehiclePositions("rapid-bus-kl")), ["A"]);
    assert.equal(up.calls(), 1);

    now += 10_000; // inside the 25 s window: no download
    assert.deepEqual(ids(await getVehiclePositions("rapid-bus-kl")), ["A"]);
    assert.equal(up.calls(), 1);

    now += 50_000; // 60 s old: answered from the copy, refreshed behind
    assert.deepEqual(ids(await getVehiclePositions("rapid-bus-kl")), ["A"]);
    assert.equal(up.calls(), 2);
    await settle();
    assert.deepEqual(ids(await getVehiclePositions("rapid-bus-kl")), ["B"]);
  });

  it("waits for fresh data once the copy is too old to show", async () => {
    Date.now = () => now;
    now += 10 * 60_000; // ten minutes later
    const up = fakeUpstream([["C"]], 30);
    assert.deepEqual(ids(await getVehiclePositions("rapid-bus-kl")), ["C"]);
    assert.equal(up.calls(), 1);
  });

  it("shares one download between simultaneous requests", async () => {
    Date.now = () => now;
    now += 10 * 60_000;
    const up = fakeUpstream([["D"]], 30);
    const answers = await Promise.all([1, 2, 3, 4].map(() => getVehiclePositions("rapid-bus-kl")));
    assert.equal(up.calls(), 1);
    for (const answer of answers) assert.deepEqual(ids(answer), ["D"]);
  });
});
