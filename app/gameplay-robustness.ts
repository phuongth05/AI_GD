import type { GameState } from "./game-state";

export interface MovementInput {
  x: number;
  y: number;
}

export interface MovementResolution {
  position: { x: number; y: number };
  normalizedInput: MovementInput;
  blockedX: boolean;
  blockedY: boolean;
}

const GAMEPLAY_KEYS = new Set([
  "w",
  "a",
  "s",
  "d",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
  " ",
]);

export function isGameplayKey(key: string): boolean {
  return GAMEPLAY_KEYS.has(key.toLowerCase());
}

export function shouldSuppressGameplayKey(
  gameState: GameState,
  key: string,
  isUiControl: boolean,
): boolean {
  return (
    !isUiControl &&
    (gameState === "TUTORIAL" || gameState === "PLAYING" || gameState === "PAUSED") &&
    isGameplayKey(key)
  );
}

export function movementInputFromKeys(keys: ReadonlySet<string>): MovementInput {
  return {
    x:
      (keys.has("d") || keys.has("arrowright") ? 1 : 0) -
      (keys.has("a") || keys.has("arrowleft") ? 1 : 0),
    y:
      (keys.has("s") || keys.has("arrowdown") ? 1 : 0) -
      (keys.has("w") || keys.has("arrowup") ? 1 : 0),
  };
}

export function normalizeMovementInput(input: MovementInput): MovementInput {
  const magnitude = Math.hypot(input.x, input.y);
  if (magnitude === 0) return { x: 0, y: 0 };
  return { x: input.x / magnitude, y: input.y / magnitude };
}

export function canOccupyCircle(
  x: number,
  y: number,
  radius: number,
  isBlocked: (cellX: number, cellY: number) => boolean,
): boolean {
  const minX = Math.floor(x - radius);
  const maxX = Math.floor(x + radius);
  const minY = Math.floor(y - radius);
  const maxY = Math.floor(y + radius);
  for (let cellY = minY; cellY <= maxY; cellY += 1) {
    for (let cellX = minX; cellX <= maxX; cellX += 1) {
      if (!isBlocked(cellX, cellY)) continue;
      const closestX = Math.max(cellX, Math.min(x, cellX + 1));
      const closestY = Math.max(cellY, Math.min(y, cellY + 1));
      const dx = x - closestX;
      const dy = y - closestY;
      if (dx * dx + dy * dy < radius * radius) return false;
    }
  }
  return true;
}

export function resolvePlayerMovement(
  position: { x: number; y: number },
  input: MovementInput,
  distance: number,
  canOccupy: (x: number, y: number) => boolean,
): MovementResolution {
  const normalizedInput = normalizeMovementInput(input);
  const moveX = normalizedInput.x * Math.max(0, distance);
  const moveY = normalizedInput.y * Math.max(0, distance);
  let x = position.x;
  let y = position.y;
  let blockedX = false;
  let blockedY = false;

  if (moveX !== 0) {
    if (canOccupy(x + moveX, y)) x += moveX;
    else blockedX = true;
  }
  if (moveY !== 0) {
    if (canOccupy(x, y + moveY)) y += moveY;
    else blockedY = true;
  }

  return { position: { x, y }, normalizedInput, blockedX, blockedY };
}

export function shouldTriggerEchoKey(isRepeat: boolean, keyAlreadyHeld: boolean): boolean {
  return !isRepeat && !keyAlreadyHeld;
}

export function canEmitEcho(
  gameState: GameState,
  now: number,
  lastEchoAt: number,
  cooldownMs: number,
): boolean {
  return gameState === "PLAYING" && now - lastEchoAt >= cooldownMs;
}

export function shouldRegisterCollision(
  now: number,
  lastCollisionAt: number,
  cooldownMs: number,
): boolean {
  return now - lastCollisionAt >= cooldownMs;
}
