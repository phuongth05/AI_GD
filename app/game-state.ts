export type GameState = "MENU" | "TUTORIAL" | "PLAYING" | "PAUSED" | "VICTORY";

const ALLOWED_TRANSITIONS: Record<GameState, readonly GameState[]> = {
  MENU: ["TUTORIAL", "PLAYING"],
  TUTORIAL: ["PLAYING"],
  PLAYING: ["PAUSED", "VICTORY"],
  PAUSED: ["PLAYING", "MENU"],
  VICTORY: ["PLAYING"],
};

export function canTransitionGameState(from: GameState, to: GameState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}
