import assert from "node:assert/strict";
import test from "node:test";
import {
  EXIT_PROXIMITY_RADIUS_CELLS,
  getExitProximityAcoustics,
  getGameplayCueAcoustics,
} from "../app/audio/AudioManager.ts";

test("exit proximity remains silent outside its small local radius", () => {
  const outside = getExitProximityAcoustics(EXIT_PROXIMITY_RADIUS_CELLS + 0.1);
  assert.equal(outside.active, false);
  assert.equal(outside.gain, 0);
});

test("exit proximity becomes gradually more noticeable only when approaching", () => {
  const edge = getExitProximityAcoustics(3.4);
  const near = getExitProximityAcoustics(1);
  assert.equal(edge.active, true);
  assert.equal(near.active, true);
  assert.ok(near.closeness > edge.closeness);
  assert.ok(near.gain > edge.gain);
  assert.ok(near.pulseRate > edge.pulseRate);
});

test("the centered proximity layer stays substantially quieter than Echo navigation", () => {
  const atExit = getExitProximityAcoustics(0);
  const echo = getGameplayCueAcoustics({ family: "ECHO", direction: "NORTH" });
  assert.ok(atExit.gain < echo.gain * 0.1);
  assert.equal("pan" in atExit, false);
});
