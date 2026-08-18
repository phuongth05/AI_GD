import assert from "node:assert/strict";
import test from "node:test";
import { getGameplayCueAcoustics } from "../app/audio/AudioManager.ts";
import {
  ECHO_STEP_INTERVAL_MS,
  WallProximityScheduler,
  createEchoBreadcrumb,
  detectNearbyWalls,
  directionBetweenCells,
} from "../app/audio/CardinalAudioNavigation.ts";
import { COLS, MAZE, ROWS, isWall, shortestPath } from "../app/game.ts";

test("cardinal Echo directions are deliberately unmistakable", () => {
  const north = getGameplayCueAcoustics({ family: "ECHO", direction: "NORTH" });
  const south = getGameplayCueAcoustics({ family: "ECHO", direction: "SOUTH" });
  const west = getGameplayCueAcoustics({ family: "ECHO", direction: "WEST" });
  const east = getGameplayCueAcoustics({ family: "ECHO", direction: "EAST" });

  assert.equal(west.pan, 0.98, "deployed output compensation for WEST changed");
  assert.equal(east.pan, -0.98, "deployed output compensation for EAST changed");
  assert.equal(north.pan, 0);
  assert.equal(south.pan, 0);
  assert.ok(north.frequency / south.frequency >= 4, "north/south pitch gap is too subtle");
  assert.equal(west.frequency, east.frequency);
});

test("wall, collision, and Echo use three distinct sound families", () => {
  const wall = getGameplayCueAcoustics({ family: "WALL", direction: "WEST", distance: 0.4 });
  const collision = getGameplayCueAcoustics({ family: "COLLISION", direction: "WEST" });
  const echo = getGameplayCueAcoustics({ family: "ECHO", direction: "WEST" });

  assert.ok(wall.gain < collision.gain && wall.gain < echo.gain);
  assert.ok(wall.duration < echo.duration);
  assert.notEqual(collision.type, wall.type);
  assert.ok(collision.endFrequency < collision.frequency * 0.5);
  assert.ok(echo.endFrequency > echo.frequency);
});

test("nearby wall detection is cardinal, local, and disappears past threshold", () => {
  const grid = ["11111", "10001", "10001", "10001", "11111"];
  const blocked = (x: number, y: number) =>
    y < 0 || y >= grid.length || x < 0 || x >= grid[0].length || grid[y][x] === "1";

  const centered = detectNearbyWalls({ x: 1.5, y: 1.5 }, blocked);
  assert.equal(centered.NORTH.near, true);
  assert.equal(centered.WEST.near, true);
  assert.equal(centered.SOUTH.near, false);
  assert.equal(centered.EAST.near, false);

  const movedAway = detectNearbyWalls({ x: 1.75, y: 1.75 }, blocked);
  assert.equal(movedAway.NORTH.near, false);
  assert.equal(movedAway.WEST.near, false);
});

test("wall scheduler emits no more than two quiet sequential pulses", () => {
  const scheduler = new WallProximityScheduler();
  const walls = detectNearbyWalls({ x: 1.5, y: 1.5 }, (x, y) => x !== 1 || y !== 1);
  const plan = scheduler.next(0, walls, -Infinity);
  assert.ok(plan);
  assert.ok(plan.events.length <= 2);
  if (plan.events.length === 2) {
    assert.ok(plan.events[1].delayMs >= 150);
  }
  assert.equal(scheduler.next(500, walls, -Infinity), null);
  assert.ok(scheduler.next(650, walls, -Infinity));
  assert.equal(scheduler.next(1_300, walls, 2_000), null);
});

test("Echo breadcrumb always starts with the BFS walkable path direction", () => {
  let checked = 0;
  let foundGeometricMismatch = false;

  for (let y = 0; y < ROWS; y += 1) {
    for (let x = 0; x < COLS; x += 1) {
      if (MAZE[y][x] === "1") continue;
      const start = { x, y };
      const path = shortestPath(start);
      if (path.length < 2) continue;
      const expected = directionBetweenCells(path[0], path[1]);
      const breadcrumb = createEchoBreadcrumb(path, isWall);
      assert.equal(breadcrumb[0], expected);
      assert.ok(breadcrumb.length >= 1 && breadcrumb.length <= 5);
      assert.ok((breadcrumb.length - 1) * ECHO_STEP_INTERVAL_MS + 340 <= 2_000);
      assert.equal(isWall(path[1].x, path[1].y), false);
      checked += 1;

      const dx = 23 - x;
      const dy = 15 - y;
      const geometric =
        Math.abs(dx) >= Math.abs(dy)
          ? dx >= 0 ? "EAST" : "WEST"
          : dy >= 0 ? "SOUTH" : "NORTH";
      if (expected !== geometric) foundGeometricMismatch = true;
    }
  }

  assert.ok(checked > 100);
  assert.equal(foundGeometricMismatch, true, "maze must exercise route-vs-geometric direction");
});

test("breadcrumb stops after communicating the first meaningful turn", () => {
  const path = [
    { x: 1, y: 4 },
    { x: 1, y: 3 },
    { x: 1, y: 2 },
    { x: 2, y: 2 },
    { x: 3, y: 2 },
    { x: 3, y: 1 },
  ];
  const clear = new Set(path.map((cell) => `${cell.x},${cell.y}`));
  const breadcrumb = createEchoBreadcrumb(
    path,
    (x, y) => !clear.has(`${x},${y}`),
  );
  assert.deepEqual(breadcrumb, ["NORTH", "NORTH", "EAST"]);
});
