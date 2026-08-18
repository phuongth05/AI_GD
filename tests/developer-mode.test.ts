import assert from "node:assert/strict";
import test from "node:test";
import { formatNearbyWalls, shouldToggleDeveloperMode } from "../app/developer-mode.ts";
import type { NearbyWalls } from "../app/audio/CardinalAudioNavigation.ts";

test("developer mode uses an undisclosed Shift+D chord instead of normal movement input", () => {
  assert.equal(shouldToggleDeveloperMode("D", true, false, false), true);
  assert.equal(shouldToggleDeveloperMode("d", false, false, false), false);
  assert.equal(shouldToggleDeveloperMode("D", true, true, false), false);
  assert.equal(shouldToggleDeveloperMode("D", true, false, true), false);
});

test("nearby wall readout reports cardinal distances and open directions", () => {
  const walls: NearbyWalls = {
    NORTH: { near: true, distance: 0.25 },
    EAST: { near: false, distance: null },
    SOUTH: { near: true, distance: 0.5 },
    WEST: { near: false, distance: null },
  };

  assert.equal(formatNearbyWalls(walls), "N:0.25 · E:OPEN · S:0.50 · W:OPEN");
});
