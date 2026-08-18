export interface PlayerAudioSettings {
  masterEnabled: boolean;
  masterVolume: number;
  navigationEnabled: boolean;
  ambientEnabled: boolean;
}

export const DEFAULT_AUDIO_SETTINGS: PlayerAudioSettings = {
  masterEnabled: true,
  masterVolume: 0.45,
  navigationEnabled: true,
  ambientEnabled: true,
};

export const AUDIO_SETTINGS_STORAGE_KEY = "echo-steps-audio-settings-v1";

export function parseAudioSettings(value: string | null): PlayerAudioSettings {
  if (!value) return { ...DEFAULT_AUDIO_SETTINGS };
  try {
    const parsed = JSON.parse(value) as Partial<PlayerAudioSettings>;
    return {
      masterEnabled:
        typeof parsed.masterEnabled === "boolean"
          ? parsed.masterEnabled
          : DEFAULT_AUDIO_SETTINGS.masterEnabled,
      masterVolume:
        typeof parsed.masterVolume === "number" && Number.isFinite(parsed.masterVolume)
          ? Math.max(0, Math.min(1, parsed.masterVolume))
          : DEFAULT_AUDIO_SETTINGS.masterVolume,
      navigationEnabled:
        typeof parsed.navigationEnabled === "boolean"
          ? parsed.navigationEnabled
          : DEFAULT_AUDIO_SETTINGS.navigationEnabled,
      ambientEnabled:
        typeof parsed.ambientEnabled === "boolean"
          ? parsed.ambientEnabled
          : DEFAULT_AUDIO_SETTINGS.ambientEnabled,
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}
