import assert from "node:assert/strict";
import test from "node:test";
import {
  EXIT,
  SPAWN,
  hasPlayerEnteredExit,
  isWall,
  shortestPath,
} from "../app/game.ts";

const PLAYER_RADIUS = 0.22;

test("the fixed exit is walkable and reachable without changing the maze", () => {
  assert.equal(isWall(EXIT.x, EXIT.y), false);
  const path = shortestPath(SPAWN, EXIT);
  assert.ok(path.length > 1);
  assert.deepEqual(path.at(-1), EXIT);
});

test("victory begins when the player's collision body enters the exit cell", () => {
  assert.equal(
    hasPlayerEnteredExit({ x: EXIT.x - PLAYER_RADIUS - 0.01, y: EXIT.y + 0.5 }, PLAYER_RADIUS),
    false,
  );
  assert.equal(
    hasPlayerEnteredExit({ x: EXIT.x - PLAYER_RADIUS + 0.01, y: EXIT.y + 0.5 }, PLAYER_RADIUS),
    true,
  );
  assert.equal(
    hasPlayerEnteredExit({ x: EXIT.x + 0.5, y: EXIT.y + 0.5 }, PLAYER_RADIUS),
    true,
  );
});
