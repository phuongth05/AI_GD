import assert from "node:assert/strict";
import test from "node:test";
import { canTransitionGameState, type GameState } from "../app/game-state.ts";

test("supports the complete basic game loop", () => {
  const route: GameState[] = [
    "MENU",
    "TUTORIAL",
    "PLAYING",
    "PAUSED",
    "PLAYING",
    "VICTORY",
    "PLAYING",
  ];
  for (let index = 1; index < route.length; index += 1) {
    assert.equal(canTransitionGameState(route[index - 1], route[index]), true);
  }
});

test("supports the optional tutorial before play", () => {
  assert.equal(canTransitionGameState("MENU", "TUTORIAL"), true);
  assert.equal(canTransitionGameState("TUTORIAL", "PLAYING"), true);
});

test("pause is reversible only from active play", () => {
  assert.equal(canTransitionGameState("PLAYING", "PAUSED"), true);
  assert.equal(canTransitionGameState("PAUSED", "PLAYING"), true);
  assert.equal(canTransitionGameState("MENU", "PAUSED"), false);
  assert.equal(canTransitionGameState("VICTORY", "PAUSED"), false);
});

test("the pause menu can return to the main menu", () => {
  assert.equal(canTransitionGameState("PAUSED", "MENU"), true);
  assert.equal(canTransitionGameState("PLAYING", "MENU"), false);
});

test("blocks hidden gameplay transitions", () => {
  assert.equal(canTransitionGameState("MENU", "VICTORY"), false);
  assert.equal(canTransitionGameState("TUTORIAL", "VICTORY"), false);
  assert.equal(canTransitionGameState("VICTORY", "TUTORIAL"), false);
});
