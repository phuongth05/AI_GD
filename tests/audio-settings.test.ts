import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AUDIO_SETTINGS,
  parseAudioSettings,
} from "../app/audio/settings.ts";

test("audio settings safely fall back when storage is unavailable or malformed", () => {
  assert.deepEqual(parseAudioSettings(null), DEFAULT_AUDIO_SETTINGS);
  assert.deepEqual(parseAudioSettings("not-json"), DEFAULT_AUDIO_SETTINGS);
});

test("audio settings preserve independent navigation and ambient choices", () => {
  const settings = parseAudioSettings(JSON.stringify({
    masterEnabled: true,
    masterVolume: 1.8,
    navigationEnabled: false,
    ambientEnabled: true,
  }));
  assert.equal(settings.masterVolume, 1);
  assert.equal(settings.navigationEnabled, false);
  assert.equal(settings.ambientEnabled, true);
});
