/* The map's stop layer draws every enabled feed; tapping a stop opens the
   board, which (with no ?feeds=) uses DEFAULT_JOURNEY_FEEDS. A feed missing
   there answers "Unknown stop" for every circle it draws — Penang did.
   Run: npm test */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEED_IDS } from "../src/config.js";
import { DEFAULT_JOURNEY_FEEDS } from "../src/routes.js";

describe("default feeds", () => {
  it("cover every enabled feed, so every stop on the map can open its board", () => {
    const missing = [...FEED_IDS].filter((id) => !DEFAULT_JOURNEY_FEEDS.includes(id));
    assert.deepEqual(missing, []);
  });
});
