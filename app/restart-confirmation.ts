export type RestartConfirmationOrigin = "PLAYING" | "PAUSED";

export function shouldOpenRestartConfirmation(
  key: string,
  gameState: string,
  isRepeat: boolean,
  confirmationOpen: boolean,
): boolean {
  return (
    !isRepeat &&
    !confirmationOpen &&
    key.toLowerCase() === "r" &&
    (gameState === "PLAYING" || gameState === "PAUSED")
  );
}

export function shouldResumeAfterRestartCancel(
  origin: RestartConfirmationOrigin,
): boolean {
  return origin === "PLAYING";
}
