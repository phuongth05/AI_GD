import assert from "node:assert/strict";
import test from "node:test";
import { GAMEPLAY_HELP, shouldOpenGameplayHelp } from "../app/gameplay-help.ts";

test("H opens static help only during active play", () => {
  assert.equal(shouldOpenGameplayHelp("h", true, false), true);
  assert.equal(shouldOpenGameplayHelp("H", true, false), true);
  assert.equal(shouldOpenGameplayHelp("h", false, false), false);
  assert.equal(shouldOpenGameplayHelp("h", true, true), false);
});

test("help copy is a fixed control and audio-language reference", () => {
  assert.deepEqual(GAMEPLAY_HELP.controls, [
    { action: "MOVE", keys: "WASD / Arrow Keys" },
    { action: "ECHO", keys: "Space" },
    { action: "PAUSE", keys: "Esc" },
  ]);
  assert.deepEqual(GAMEPLAY_HELP.audioLanguage, [
    "Soft sound = nearby wall",
    "Impact = collision",
    "Clear Echo = route toward exit",
  ]);
});
