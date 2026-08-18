import assert from "node:assert/strict";
import test from "node:test";
import { getNavigationCueAcoustics } from "../app/audio/AudioManager.ts";
import {
  NavigationPulseScheduler,
  analyzeLocalGeometry,
  createNavigationCuePlan,
  worldOffsetToAudioSector,
  type LocalGeometryState,
} from "../app/audio/NavigationAudioLanguage.ts";

const PLAYER = { x: 2.5, y: 2.5 };

function geometry(open: Array<"front" | "left" | "right">): LocalGeometryState {
  const clear = new Set(["2,2"]);
  if (open.includes("front")) {
    clear.add("2,1");
    clear.add("2,0");
  }
  if (open.includes("left")) {
    clear.add("1,2");
    clear.add("0,2");
  }
  if (open.includes("right")) {
    clear.add("3,2");
    clear.add("4,2");
  }
  return analyzeLocalGeometry(
    PLAYER,
    "north",
    (x, y) => x < 0 || x > 4 || y < 0 || y > 4 || !clear.has(`${x},${y}`),
  );
}

function assertSequential(state: LocalGeometryState): void {
  const plan = createNavigationCuePlan(state);
  assert.ok(plan.events.length >= 1);
  for (let index = 1; index < plan.events.length; index += 1) {
    const previous = plan.events[index - 1];
    assert.ok(
      plan.events[index].delayMs >= previous.delayMs + previous.durationMs,
      `${state.geometryType} overlaps cue ${index - 1} and ${index}`,
    );
  }
}

test("world directions are converted to player-relative sectors", () => {
  const northWall = { x: 0, y: -1 };
  assert.equal(worldOffsetToAudioSector(northWall, "north"), "FRONT");
  assert.equal(worldOffsetToAudioSector(northWall, "east"), "LEFT");
  assert.equal(worldOffsetToAudioSector(northWall, "west"), "RIGHT");
  assert.equal(worldOffsetToAudioSector(northWall, "south"), "NONE");
});

test("isolated cue grammar exaggerates stereo and separates wall from opening", () => {
  const leftWall = getNavigationCueAcoustics({ kind: "WALL", sector: "LEFT", distance: 0.7 });
  const frontWall = getNavigationCueAcoustics({ kind: "WALL", sector: "FRONT", distance: 0.7 });
  const rightWall = getNavigationCueAcoustics({ kind: "WALL", sector: "RIGHT", distance: 0.7 });
  const opening = getNavigationCueAcoustics({ kind: "OPENING", sector: "LEFT", distance: 4 });

  assert.equal(leftWall.pan, -0.98);
  assert.equal(frontWall.pan, 0);
  assert.equal(rightWall.pan, 0.98);
  assert.ok(leftWall.endFrequency < leftWall.frequency, "wall must descend");
  assert.ok(opening.endFrequency > opening.frequency, "opening must rise");
  assert.ok(opening.duration > leftWall.duration * 2, "opening must be perceptually longer");
  assert.notEqual(opening.type, leftWall.type);
});

test("semantic geometry classifications are deterministic", () => {
  assert.equal(geometry(["front"]).geometryType, "CORRIDOR");
  assert.equal(geometry(["front", "left"]).geometryType, "LEFT_TURN");
  assert.equal(geometry(["front", "right"]).geometryType, "RIGHT_TURN");
  assert.equal(geometry(["left", "right"]).geometryType, "T_JUNCTION");
  assert.equal(geometry([]).geometryType, "DEAD_END");
  assert.equal(geometry(["front", "left", "right"]).geometryType, "OPEN_AREA");
});

test("corridor grammar emits one centered opening cue", () => {
  const plan = createNavigationCuePlan(geometry(["front"]));
  assert.deepEqual(
    plan.events.map(({ kind, sector }) => ({ kind, sector })),
    [{ kind: "OPENING", sector: "FRONT" }],
  );
});

test("left and right corners mirror wall-then-opening grammar", () => {
  const left = createNavigationCuePlan(geometry(["left"]));
  const right = createNavigationCuePlan(geometry(["right"]));
  assert.deepEqual(
    left.events.map(({ kind, sector, emphasis }) => ({ kind, sector, emphasis })),
    [
      { kind: "WALL", sector: "FRONT", emphasis: "secondary" },
      { kind: "OPENING", sector: "LEFT", emphasis: undefined },
    ],
  );
  assert.deepEqual(
    right.events.map(({ kind, sector, emphasis }) => ({ kind, sector, emphasis })),
    [
      { kind: "WALL", sector: "FRONT", emphasis: "secondary" },
      { kind: "OPENING", sector: "RIGHT", emphasis: undefined },
    ],
  );
});

test("T-junction and dead-end patterns remain sequential", () => {
  const junction = createNavigationCuePlan(geometry(["left", "right"]));
  assert.deepEqual(
    junction.events.map(({ kind, sector }) => ({ kind, sector })),
    [
      { kind: "OPENING", sector: "LEFT" },
      { kind: "OPENING", sector: "RIGHT" },
    ],
  );

  const deadEnd = createNavigationCuePlan(geometry([]));
  assert.equal(deadEnd.events.length, 3);
  assert.ok(deadEnd.events.every((cue) => cue.kind === "WALL" && cue.sector === "FRONT"));

  for (const state of [geometry(["front"]), geometry(["left"]), geometry(["right"]), geometry(["left", "right"]), geometry([])]) {
    assertSequential(state);
  }
});

test("scheduler scans immediately after a facing change and throttles stable motion", () => {
  const scheduler = new NavigationPulseScheduler();
  const north = geometry(["front"]);
  const east = { ...north, facing: "east" as const };

  assert.ok(scheduler.next(0, north, true).plan);
  assert.equal(scheduler.next(300, north, true).plan, null);
  const turn = scheduler.next(310, east, true);
  assert.equal(turn.orientationChanged, true);
  assert.ok(turn.plan);
  assert.equal(scheduler.next(600, east, true).plan, null);
  assert.ok(scheduler.next(810, east, true).plan);
});
