import assert from "node:assert/strict";
import test from "node:test";
import { isAudioFirstNavigationUnavailable } from "../app/audio/audio-first-safety.ts";

test("Audio First is blocked when required audio is muted or disabled", () => {
  assert.equal(
    isAudioFirstNavigationUnavailable({
      mode: "audio-first",
      masterAudioEnabled: false,
      navigationAudioEnabled: true,
      availability: "ready",
    }),
    true,
  );
  assert.equal(
    isAudioFirstNavigationUnavailable({
      mode: "audio-first",
      masterAudioEnabled: true,
      navigationAudioEnabled: false,
      availability: "ready",
    }),
    true,
  );
});

test("Audio First is blocked after Web Audio reports a failure", () => {
  assert.equal(
    isAudioFirstNavigationUnavailable({
      mode: "audio-first",
      masterAudioEnabled: true,
      navigationAudioEnabled: true,
      availability: "failed",
    }),
    true,
  );
});

test("Visual mode remains playable without navigation audio", () => {
  assert.equal(
    isAudioFirstNavigationUnavailable({
      mode: "visual-audio",
      masterAudioEnabled: false,
      navigationAudioEnabled: false,
      availability: "failed",
    }),
    false,
  );
});
