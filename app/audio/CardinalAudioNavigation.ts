import type { Cell } from "../game";

export type CardinalDirection = "NORTH" | "SOUTH" | "WEST" | "EAST";
export type AudioPriority = "COLLISION" | "ECHO" | "WALL" | "NONE";

export interface NearbyWall {
  near: boolean;
  distance: number | null;
}

export type NearbyWalls = Record<CardinalDirection, NearbyWall>;

export interface WallProximityEvent {
  direction: CardinalDirection;
  distance: number;
  delayMs: number;
}

export interface WallProximityPlan {
  events: WallProximityEvent[];
  durationMs: number;
}

const CARDINAL_VECTORS: Record<CardinalDirection, { x: number; y: number }> = {
  NORTH: { x: 0, y: -1 },
  SOUTH: { x: 0, y: 1 },
  WEST: { x: -1, y: 0 },
  EAST: { x: 1, y: 0 },
};

export const EMPTY_NEARBY_WALLS: NearbyWalls = {
  NORTH: { near: false, distance: null },
  SOUTH: { near: false, distance: null },
  WEST: { near: false, distance: null },
  EAST: { near: false, distance: null },
};

export const ECHO_STEP_INTERVAL_MS = 390;

function distanceToNearbyWall(
  player: { x: number; y: number },
  direction: CardinalDirection,
  isBlocked: (x: number, y: number) => boolean,
  threshold: number,
): number | null {
  const vector = CARDINAL_VECTORS[direction];
  const step = 0.0125;
  for (let distance = step; distance <= threshold; distance += step) {
    const x = player.x + vector.x * distance;
    const y = player.y + vector.y * distance;
    if (isBlocked(Math.floor(x), Math.floor(y))) return distance;
  }
  return null;
}

/** Detects only walls close enough to affect the player's immediate clearance. */
export function detectNearbyWalls(
  player: { x: number; y: number },
  isBlocked: (x: number, y: number) => boolean,
  threshold = 0.68,
): NearbyWalls {
  return Object.fromEntries(
    (Object.keys(CARDINAL_VECTORS) as CardinalDirection[]).map((direction) => {
      const distance = distanceToNearbyWall(player, direction, isBlocked, threshold);
      return [direction, { near: distance !== null, distance }];
    }),
  ) as NearbyWalls;
}

export function directionBetweenCells(from: Cell, to: Cell): CardinalDirection | null {
  if (to.y < from.y) return "NORTH";
  if (to.y > from.y) return "SOUTH";
  if (to.x < from.x) return "WEST";
  if (to.x > from.x) return "EAST";
  return null;
}

/**
 * Returns at most five route steps, stopping immediately after the first turn
 * or after choosing a branch at the first intersection.
 */
export function createEchoBreadcrumb(
  path: Cell[],
  isBlocked: (x: number, y: number) => boolean,
  maxSteps = 5,
): CardinalDirection[] {
  const directions = path
    .slice(0, maxSteps + 1)
    .slice(1)
    .map((cell, index) => directionBetweenCells(path[index], cell))
    .filter((direction): direction is CardinalDirection => direction !== null);

  if (directions.length <= 1) return directions;
  let stopLength = directions.length;

  for (let index = 1; index < directions.length; index += 1) {
    if (directions[index] !== directions[index - 1]) {
      stopLength = Math.min(stopLength, index + 1);
      break;
    }
  }

  for (let pathIndex = 1; pathIndex < Math.min(path.length - 1, maxSteps); pathIndex += 1) {
    const cell = path[pathIndex];
    const openDirections = Object.values(CARDINAL_VECTORS).filter(
      ({ x, y }) => !isBlocked(cell.x + x, cell.y + y),
    ).length;
    if (openDirections >= 3) {
      stopLength = Math.min(stopLength, pathIndex + 1);
      break;
    }
  }

  return directions.slice(0, Math.max(1, stopLength));
}

export class WallProximityScheduler {
  private lastPulseAt = -Infinity;

  reset(): void {
    this.lastPulseAt = -Infinity;
  }

  next(now: number, walls: NearbyWalls, suppressedUntil: number): WallProximityPlan | null {
    if (now < suppressedUntil || now - this.lastPulseAt < 650) return null;
    const closest = (Object.entries(walls) as Array<[CardinalDirection, NearbyWall]>)
      .filter((entry): entry is [CardinalDirection, NearbyWall & { distance: number }] =>
        entry[1].near && entry[1].distance !== null,
      )
      .sort((left, right) => left[1].distance - right[1].distance)
      .slice(0, 2);
    if (closest.length === 0) return null;

    this.lastPulseAt = now;
    return {
      events: closest.map(([direction, wall], index) => ({
        direction,
        distance: wall.distance,
        delayMs: index * 170,
      })),
      durationMs: (closest.length - 1) * 170 + 70,
    };
  }
}
