export type AudioNavigationMode = "visual-audio" | "audio-first";
export type AudioAvailability = "idle" | "ready" | "failed";

interface AudioFirstSafetyState {
  mode: AudioNavigationMode;
  masterAudioEnabled: boolean;
  navigationAudioEnabled: boolean;
  availability: AudioAvailability;
}

export function isAudioFirstNavigationUnavailable(state: AudioFirstSafetyState): boolean {
  return (
    state.mode === "audio-first" &&
    (!state.masterAudioEnabled ||
      !state.navigationAudioEnabled ||
      state.availability === "failed")
  );
}
