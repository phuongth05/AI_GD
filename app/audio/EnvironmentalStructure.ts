import type {
  AudioWorldPosition,
  FacingDirection,
  SpatialCueOptions,
} from "./AudioManager";
import { probeDirectionalObstacles } from "./DirectionalObstacleProbe";

export type EnvironmentalStructure =
  | "corridor"
  | "wide-opening"
  | "left-opening"
  | "right-opening"
  | "intersection"
  | "dead-end"
  | "corner";

export type TurnSide = "left" | "right" | null;

export interface EnvironmentalStructureContext {
  structure: EnvironmentalStructure;
  turnSide: TurnSide;
  cell: { x: number; y: number };
}

interface Vector {
  x: number;
  y: number;
}

const FORWARD_VECTORS: Record<Exclude<FacingDirection, "idle">, Vector> = {
  north: { x: 0, y: -1 },
  south: { x: 0, y: 1 },
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
};

const STRUCTURE_LABELS: Record<EnvironmentalStructure, string> = {
  corridor: "corridor",
  "wide-opening": "wide opening",
  "left-opening": "left opening",
  "right-opening": "right opening",
  intersection: "intersection",
  "dead-end": "dead end",
  corner: "corner",
};

export function environmentalStructureLabel(
  structure: EnvironmentalStructure,
): string {
  return STRUCTURE_LABELS[structure];
}

function isOpen(
  cell: { x: number; y: number },
  vector: Vector,
  isBlocked: (cellX: number, cellY: number) => boolean,
): boolean {
  return !isBlocked(cell.x + vector.x, cell.y + vector.y);
}

function detectCornerAhead(
  cell: { x: number; y: number },
  forward: Vector,
  right: Vector,
  isBlocked: (cellX: number, cellY: number) => boolean,
): TurnSide {
  const ahead = { x: cell.x + forward.x, y: cell.y + forward.y };
  if (isBlocked(ahead.x, ahead.y)) return null;
  const aheadIsBlocked = isBlocked(ahead.x + forward.x, ahead.y + forward.y);
  if (!aheadIsBlocked) return null;
  const leftOpen = !isBlocked(ahead.x - right.x, ahead.y - right.y);
  const rightOpen = !isBlocked(ahead.x + right.x, ahead.y + right.y);
  if (leftOpen === rightOpen) return null;
  return leftOpen ? "left" : "right";
}

/** Detects local topology relative to the player's most recent heading. */
export function detectEnvironmentalStructure(
  player: { x: number; y: number },
  facing: Exclude<FacingDirection, "idle">,
  isBlocked: (cellX: number, cellY: number) => boolean,
): EnvironmentalStructureContext {
  const cell = { x: Math.floor(player.x), y: Math.floor(player.y) };
  const forward = FORWARD_VECTORS[facing];
  const right = { x: -forward.y, y: forward.x };
  const frontOpen = isOpen(cell, forward, isBlocked);
  const leftOpen = isOpen(cell, { x: -right.x, y: -right.y }, isBlocked);
  const rightOpen = isOpen(cell, right, isBlocked);
  const probes = probeDirectionalObstacles(player, facing, isBlocked, 3.2);
  const distanceByDirection = new Map(
    probes.map((probe) => [probe.direction, probe.distance]),
  );
  const frontLeftClearance = distanceByDirection.get("front-left") ?? 3.2;
  const frontRightClearance = distanceByDirection.get("front-right") ?? 3.2;
  const leftClearance = distanceByDirection.get("left") ?? 3.2;
  const rightClearance = distanceByDirection.get("right") ?? 3.2;
  const isWide =
    frontLeftClearance > 1.45 &&
    frontRightClearance > 1.45 &&
    leftClearance > 1.15 &&
    rightClearance > 1.15;

  if (isWide) {
    return { structure: "wide-opening", turnSide: null, cell };
  }
  if (!frontOpen && !leftOpen && !rightOpen) {
    return { structure: "dead-end", turnSide: null, cell };
  }
  if (leftOpen && rightOpen) {
    return { structure: "intersection", turnSide: null, cell };
  }
  if (!frontOpen && leftOpen !== rightOpen) {
    return {
      structure: "corner",
      turnSide: leftOpen ? "left" : "right",
      cell,
    };
  }
  if (frontOpen && leftOpen && !rightOpen) {
    return { structure: "left-opening", turnSide: "left", cell };
  }
  if (frontOpen && rightOpen && !leftOpen) {
    return { structure: "right-opening", turnSide: "right", cell };
  }
  const nearbyCorner = frontOpen
    ? detectCornerAhead(cell, forward, right, isBlocked)
    : null;
  if (nearbyCorner) {
    return { structure: "corner", turnSide: nearbyCorner, cell };
  }

  return {
    structure: "corridor",
    turnSide: null,
    cell,
  };
}

function cuePosition(
  player: { x: number; y: number },
  facing: Exclude<FacingDirection, "idle">,
  forwardDistance: number,
  rightDistance: number,
): AudioWorldPosition {
  const forward = FORWARD_VECTORS[facing];
  const right = { x: -forward.y, y: forward.x };
  return {
    x: player.x + forward.x * forwardDistance + right.x * rightDistance,
    y: 0,
    z: player.y + forward.y * forwardDistance + right.y * rightDistance,
  };
}

function baseCue(
  position: AudioWorldPosition,
  overrides: Omit<SpatialCueOptions, "position">,
): SpatialCueOptions {
  return {
    position,
    refDistance: 1.1,
    maxDistance: 6,
    rolloffFactor: 0.78,
    ...overrides,
  };
}

/**
 * A small, consistent audio vocabulary: short/bright means reflection or
 * blockage; long/low means open space; denser left-centre-right rhythms mean
 * more route choices.
 */
export function createEnvironmentalAudioPattern(
  context: EnvironmentalStructureContext,
  player: { x: number; y: number },
  facing: Exclude<FacingDirection, "idle">,
): SpatialCueOptions[] {
  const position = (forward: number, right: number) =>
    cuePosition(player, facing, forward, right);

  switch (context.structure) {
    case "corridor":
      return [
        baseCue(position(0.35, -0.72), {
          frequency: 282,
          endFrequency: 258,
          duration: 0.1,
          gain: 0.014,
          type: "sine",
        }),
        baseCue(position(0.35, 0.72), {
          frequency: 282,
          endFrequency: 258,
          duration: 0.1,
          gain: 0.014,
          type: "sine",
          delay: 0.055,
        }),
      ];
    case "wide-opening":
      return [-1, 1].map((side, index) =>
        baseCue(position(1.1, side * 2.5), {
          frequency: 252,
          endFrequency: 188,
          duration: 0.24,
          gain: 0.023,
          type: "sine",
          delay: index * 0.065,
        }),
      );
    case "left-opening":
    case "right-opening": {
      const side = context.structure === "left-opening" ? -1 : 1;
      return [
        baseCue(position(0.85, side * 2.6), {
          frequency: 278,
          endFrequency: 196,
          duration: 0.26,
          gain: 0.026,
          type: "sine",
        }),
      ];
    }
    case "dead-end":
      return [
        baseCue(position(0.78, 0), {
          frequency: 492,
          endFrequency: 414,
          duration: 0.105,
          gain: 0.034,
          type: "triangle",
        }),
        baseCue(position(0.92, 0), {
          frequency: 404,
          endFrequency: 336,
          duration: 0.115,
          gain: 0.028,
          type: "triangle",
          delay: 0.17,
        }),
      ];
    case "intersection":
      return [-1, 0, 1].map((side, index) =>
        baseCue(position(side === 0 ? 2.2 : 1.05, side * 2.35), {
          frequency: 252 + index * 46,
          endFrequency: 224 + index * 42,
          duration: 0.16,
          gain: 0.021,
          type: "sine",
          delay: index * 0.105,
        }),
      );
    case "corner": {
      const side = context.turnSide === "left" ? -1 : 1;
      return [
        baseCue(position(0.76, 0), {
          frequency: 458,
          endFrequency: 390,
          duration: 0.095,
          gain: 0.027,
          type: "triangle",
        }),
        baseCue(position(0.72, side * 2.45), {
          frequency: 286,
          endFrequency: 198,
          duration: 0.24,
          gain: 0.025,
          type: "sine",
          delay: 0.145,
        }),
      ];
    }
  }
}
