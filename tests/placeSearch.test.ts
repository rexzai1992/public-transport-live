/* Place search against a fake Photon: a busy upstream (503) or a stall must
   not turn into "no such place". Run: npm test */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { searchPlaces } from "../src/places.js";

const realFetch = globalThis.fetch;
const realNow = Date.now;

function photonAnswer(name: string): Response {
  return new Response(
    JSON.stringify({
      features: [
        {
          geometry: { coordinates: [100.3298, 5.4146] },
          properties: { name, osm_key: "building", osm_value: "yes", city: "George Town", countrycode: "MY" }
        }
      ]
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

/* Each call takes the next scripted answer: a Response, or "fail" for HTTP 503. */
function scriptFetch(answers: Array<Response | "fail">): { calls: () => number } {
  let calls = 0;
  globalThis.fetch = (async () => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls += 1;
    return answer === "fail" ? new Response("busy", { status: 503 }) : answer;
  }) as typeof fetch;
  return { calls: () => calls };
}

afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

describe("place search when Photon is busy", () => {
  it("retries once after a 503 and returns the answer", async () => {
    const fake = scriptFetch(["fail", photonAnswer("KOMTAR")]);
    const places = await searchPlaces("komtar retry", "my");
    assert.equal(fake.calls(), 2);
    assert.deepEqual(places.map((p) => p.name), ["KOMTAR"]);
  });

  it("throws, rather than answering an empty list, when both tries fail", async () => {
    const fake = scriptFetch(["fail", "fail"]);
    await assert.rejects(searchPlaces("unreachable plaza", "my"), /photon 503/);
    assert.equal(fake.calls(), 2);
  });

  it("falls back to an older answer for the same words", async () => {
    scriptFetch([photonAnswer("Queensbay Mall")]);
    assert.equal((await searchPlaces("queensbay stale", "my")).length, 1);

    // Seven hours later the cached answer has expired and Photon is down.
    const later = realNow() + 7 * 60 * 60 * 1000;
    Date.now = () => later;
    const fake = scriptFetch(["fail", "fail"]);
    const places = await searchPlaces("queensbay stale", "my");
    assert.equal(fake.calls(), 2);
    assert.deepEqual(places.map((p) => p.name), ["Queensbay Mall"]);
  });
});
