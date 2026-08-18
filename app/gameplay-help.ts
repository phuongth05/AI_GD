export const GAMEPLAY_HELP = {
  controls: [
    { action: "MOVE", keys: "WASD / Arrow Keys" },
    { action: "ECHO", keys: "Space" },
    { action: "PAUSE", keys: "Esc" },
  ],
  audioLanguage: [
    "Soft sound = nearby wall",
    "Impact = collision",
    "Clear Echo = route toward exit",
  ],
} as const;

export function shouldOpenGameplayHelp(
  key: string,
  isPlaying: boolean,
  isRepeat: boolean,
): boolean {
  return isPlaying && !isRepeat && key.toLowerCase() === "h";
}
