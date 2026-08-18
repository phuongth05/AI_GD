import assert from "node:assert/strict";
import test from "node:test";
import {
  shouldOpenRestartConfirmation,
  shouldResumeAfterRestartCancel,
} from "../app/restart-confirmation.ts";

test("R requests restart confirmation only during an active or paused run", () => {
  assert.equal(shouldOpenRestartConfirmation("r", "PLAYING", false, false), true);
  assert.equal(shouldOpenRestartConfirmation("R", "PAUSED", false, false), true);
  assert.equal(shouldOpenRestartConfirmation("r", "MENU", false, false), false);
  assert.equal(shouldOpenRestartConfirmation("r", "TUTORIAL", false, false), false);
  assert.equal(shouldOpenRestartConfirmation("r", "VICTORY", false, false), false);
});

test("restart shortcut ignores key repeat and an already-open confirmation", () => {
  assert.equal(shouldOpenRestartConfirmation("r", "PLAYING", true, false), false);
  assert.equal(shouldOpenRestartConfirmation("r", "PLAYING", false, true), false);
  assert.equal(shouldOpenRestartConfirmation("h", "PLAYING", false, false), false);
});

test("cancel resumes only when confirmation interrupted active play", () => {
  assert.equal(shouldResumeAfterRestartCancel("PLAYING"), true);
  assert.equal(shouldResumeAfterRestartCancel("PAUSED"), false);
});
