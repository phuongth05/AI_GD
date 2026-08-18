import assert from "node:assert/strict";
import test from "node:test";
import {
  createRunStats,
  recordRunCellVisit,
  recordRunDirection,
  shiftRunStatsAfterPause,
  updateRunStatsClock,
} from "../app/run-stats.ts";

test("run stats start locally with a fresh visited-cell set and selected mode", () => {
  const stats = createRunStats(1_000, "AUDIO_FIRST", "4,7");
  assert.equal(stats.startTime, 1_000);
  assert.equal(stats.mode, "AUDIO_FIRST");
  assert.deepEqual([...stats.cellsVisited], ["4,7"]);
  assert.equal(stats.echoCount, 0);
  assert.equal(stats.collisionCount, 0);
});

test("run clocks exclude paused time", () => {
  const stats = createRunStats(1_000, "VISUAL_AUDIO");
  updateRunStatsClock(stats, 3_000, 2_500);
  assert.equal(stats.elapsedTime, 2_000);
  assert.equal(stats.timeSinceLastMeaningfulMovement, 500);

  shiftRunStatsAfterPause(stats, 5_000);
  updateRunStatsClock(stats, 8_000, 7_500);
  assert.equal(stats.elapsedTime, 2_000);
  assert.equal(stats.timeSinceLastMeaningfulMovement, 500);
});

test("direction changes and recent cell returns are counted without storing analytics", () => {
  const stats = createRunStats(0, "VISUAL_AUDIO", "1,1");
  let direction = recordRunDirection(stats, "idle", "east", true);
  direction = recordRunDirection(stats, direction, "north", true);
  recordRunDirection(stats, direction, "north", true);
  assert.equal(stats.directionChangeCount, 1);

  const recentVisits = new Map<string, number>([["1,1", 0]]);
  recordRunCellVisit(stats, recentVisits, "2,1", 1_000);
  recordRunCellVisit(stats, recentVisits, "1,1", 2_000);
  assert.equal(stats.recentCellReturnCount, 1);
  assert.deepEqual(new Set(stats.cellsVisited), new Set(["1,1", "2,1"]));
});

test("creating a new run does not reuse telemetry from the previous run", () => {
  const first = createRunStats(0, "VISUAL_AUDIO");
  first.echoCount = 5;
  first.cellsVisited.add("2,1");

  const restarted = createRunStats(10_000, "AUDIO_FIRST");
  assert.equal(restarted.echoCount, 0);
  assert.deepEqual([...restarted.cellsVisited], ["1,1"]);
  assert.equal(restarted.mode, "AUDIO_FIRST");
});
