import assert from "node:assert/strict";
import test from "node:test";
import { MAZE, isWall } from "../app/game";
import {
  createEnvironmentalAudioPattern,
  detectEnvironmentalStructure,
  type EnvironmentalStructure,
} from "../app/audio/EnvironmentalStructure";

const FACINGS = ["north", "east", "south", "west"] as const;

test("the fixed maze exposes every requested structural cue", () => {
  const detected = new Set<EnvironmentalStructure>();

  for (let y = 0; y < MAZE.length; y += 1) {
    for (let x = 0; x < MAZE[0].length; x += 1) {
      if (isWall(x, y)) continue;
      for (const facing of FACINGS) {
        const player = { x: x + 0.5, y: y + 0.5 };
        const context = detectEnvironmentalStructure(player, facing, isWall);
        const pattern = createEnvironmentalAudioPattern(context, player, facing);
        detected.add(context.structure);
        assert.ok(pattern.length >= 1 && pattern.length <= 3);
        assert.ok(
          pattern.every(
            (cue) =>
              Number.isFinite(cue.position.x) &&
              Number.isFinite(cue.position.z) &&
              cue.duration > 0,
          ),
        );
      }
    }
  }

  for (const structure of [
    "corridor",
    "left-opening",
    "right-opening",
    "intersection",
    "dead-end",
    "corner",
  ] satisfies EnvironmentalStructure[]) {
    assert.ok(detected.has(structure), `missing ${structure}`);
  }
});

test("an open room is distinguished from a junction", () => {
  const room = [
    "1111111",
    "1000001",
    "1000001",
    "1000001",
    "1000001",
    "1000001",
    "1111111",
  ];
  const blocked = (x: number, y: number) =>
    y < 0 || y >= room.length || x < 0 || x >= room[0].length || room[y][x] === "1";
  const context = detectEnvironmentalStructure({ x: 3.5, y: 3.5 }, "north", blocked);
  assert.equal(context.structure, "wide-opening");
});

