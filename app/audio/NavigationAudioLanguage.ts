import type {
  FacingDirection,
  NavigationCueKind,
  NavigationSector,
} from "./AudioManager";

export type GeometryType =
  | "CORRIDOR"
  | "LEFT_TURN"
  | "RIGHT_TURN"
  | "T_JUNCTION"
  | "DEAD_END"
  | "OPEN_AREA";

export type NavigationAudioOutput =
  | "FRONT_WALL"
  | "LEFT_WALL"
  | "RIGHT_WALL"
  | "FRONT_OPEN"
  | "LEFT_OPEN"
  | "RIGHT_OPEN"
  | "NONE";

export interface LocalDirectionGeometry {
  blocked: boolean;
  open: boolean;
  distance: number;
}

export interface LocalGeometryState {
  facing: Exclude<FacingDirection, "idle">;
  frontBlocked: boolean;
  leftBlocked: boolean;
  rightBlocked: boolean;
  frontDistance: number;
  leftDistance: number;
  rightDistance: number;
  frontOpen: boolean;
  leftOpen: boolean;
  rightOpen: boolean;
  geometryType: GeometryType;
  front: LocalDirectionGeometry;
  left: LocalDirectionGeometry;
  right: LocalDirectionGeometry;
}

export interface NavigationCueEvent {
  kind: NavigationCueKind;
  sector: Exclude<NavigationSector, "NONE">;
  distance: number;
  output: Exclude<NavigationAudioOutput, "NONE">;
  delayMs: number;
  durationMs: number;
  emphasis?: "primary" | "secondary";
  lowReflection?: boolean;
}

export interface NavigationCuePlan {
  events: NavigationCueEvent[];
  durationMs: number;
}

export interface NavigationSchedulerDecision {
  orientationChanged: boolean;
  plan: NavigationCuePlan | null;
}

interface Vector {
  x: number;
  y: number;
}

const FACING_VECTORS: Record<Exclude<FacingDirection, "idle">, Vector> = {
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  south: { x: 0, y: 1 },
  west: { x: -1, y: 0 },
};

const MAX_GEOMETRY_DISTANCE = 6;

function sectorVector(
  facing: Exclude<FacingDirection, "idle">,
  sector: Exclude<NavigationSector, "NONE">,
): Vector {
  const forward = FACING_VECTORS[facing];
  const right = { x: -forward.y, y: forward.x };
  if (sector === "FRONT") return forward;
  return sector === "RIGHT" ? right : { x: -right.x, y: -right.y };
}

function distanceToWall(
  player: { x: number; y: number },
  ray: Vector,
  isBlocked: (cellX: number, cellY: number) => boolean,
  maxDistance = MAX_GEOMETRY_DISTANCE,
): number {
  const step = 0.055;
  let lastClear = 0;
  for (let distance = 0.055; distance <= maxDistance; distance += step) {
    const x = player.x + ray.x * distance;
    const y = player.y + ray.y * distance;
    if (!isBlocked(Math.floor(x), Math.floor(y))) {
      lastClear = distance;
      continue;
    }

    let clear = lastClear;
    let blocked = distance;
    for (let iteration = 0; iteration < 6; iteration += 1) {
      const midpoint = (clear + blocked) / 2;
      const midX = player.x + ray.x * midpoint;
      const midY = player.y + ray.y * midpoint;
      if (isBlocked(Math.floor(midX), Math.floor(midY))) blocked = midpoint;
      else clear = midpoint;
    }
    return blocked;
  }
  return maxDistance;
}

function localDirectionGeometry(
  player: { x: number; y: number },
  facing: Exclude<FacingDirection, "idle">,
  sector: Exclude<NavigationSector, "NONE">,
  isBlocked: (cellX: number, cellY: number) => boolean,
): LocalDirectionGeometry {
  const vector = sectorVector(facing, sector);
  const cell = { x: Math.floor(player.x), y: Math.floor(player.y) };
  const blocked = isBlocked(cell.x + vector.x, cell.y + vector.y);
  return {
    blocked,
    open: !blocked,
    distance: distanceToWall(player, vector, isBlocked),
  };
}

/**
 * Converts a world-space offset into one of three deliberately broad,
 * player-relative sectors. Rear geometry is intentionally silent.
 */
export function worldOffsetToAudioSector(
  offset: Vector,
  facing: Exclude<FacingDirection, "idle">,
): NavigationSector {
  const forward = FACING_VECTORS[facing];
  const right = { x: -forward.y, y: forward.x };
  const forwardAmount = offset.x * forward.x + offset.y * forward.y;
  const rightAmount = offset.x * right.x + offset.y * right.y;
  const angle = Math.atan2(rightAmount, forwardAmount) * (180 / Math.PI);
  if (angle >= -45 && angle <= 45) return "FRONT";
  if (angle > 45 && angle <= 135) return "RIGHT";
  if (angle < -45 && angle >= -135) return "LEFT";
  return "NONE";
}

export function analyzeLocalGeometry(
  player: { x: number; y: number },
  facing: Exclude<FacingDirection, "idle">,
  isBlocked: (cellX: number, cellY: number) => boolean,
): LocalGeometryState {
  const front = localDirectionGeometry(player, facing, "FRONT", isBlocked);
  const left = localDirectionGeometry(player, facing, "LEFT", isBlocked);
  const right = localDirectionGeometry(player, facing, "RIGHT", isBlocked);

  let geometryType: GeometryType = "CORRIDOR";
  if (front.blocked && left.blocked && right.blocked) {
    geometryType = "DEAD_END";
  } else if (front.blocked && left.open && right.open) {
    geometryType = "T_JUNCTION";
  } else if (left.open && right.open && front.open) {
    geometryType = "OPEN_AREA";
  } else if (left.open && right.blocked) {
    geometryType = "LEFT_TURN";
  } else if (right.open && left.blocked) {
    geometryType = "RIGHT_TURN";
  }

  return {
    facing,
    frontBlocked: front.blocked,
    leftBlocked: left.blocked,
    rightBlocked: right.blocked,
    frontDistance: front.distance,
    leftDistance: left.distance,
    rightDistance: right.distance,
    frontOpen: front.open,
    leftOpen: left.open,
    rightOpen: right.open,
    geometryType,
    front,
    left,
    right,
  };
}

function event(
  kind: NavigationCueKind,
  sector: Exclude<NavigationSector, "NONE">,
  distance: number,
  delayMs: number,
  options?: {
    emphasis?: "primary" | "secondary";
    lowReflection?: boolean;
  },
): NavigationCueEvent {
  const output = `${sector}_${kind === "WALL" ? "WALL" : "OPEN"}` as Exclude<
    NavigationAudioOutput,
    "NONE"
  >;
  return {
    kind,
    sector,
    distance,
    output,
    delayMs,
    durationMs: kind === "WALL" ? 82 : 245,
    ...options,
  };
}

function plan(events: NavigationCueEvent[]): NavigationCuePlan {
  return {
    events,
    durationMs: Math.max(...events.map((cue) => cue.delayMs + cue.durationMs)),
  };
}

/** Produces one semantic pattern; events inside a pattern never overlap. */
export function createNavigationCuePlan(
  geometry: LocalGeometryState,
): NavigationCuePlan {
  if (geometry.geometryType === "DEAD_END") {
    return plan([
      event("WALL", "FRONT", geometry.frontDistance, 0, { lowReflection: true }),
      event("WALL", "FRONT", geometry.frontDistance, 135, { lowReflection: true }),
      event("WALL", "FRONT", geometry.frontDistance, 270, { lowReflection: true }),
    ]);
  }

  if (geometry.geometryType === "T_JUNCTION") {
    return plan([
      event("OPENING", "LEFT", geometry.leftDistance, 0),
      event("OPENING", "RIGHT", geometry.rightDistance, 315),
    ]);
  }

  if (geometry.frontBlocked && geometry.leftOpen && geometry.rightBlocked) {
    return plan([
      event("WALL", "FRONT", geometry.frontDistance, 0, {
        emphasis: "secondary",
      }),
      event("OPENING", "LEFT", geometry.leftDistance, 175),
    ]);
  }

  if (geometry.frontBlocked && geometry.rightOpen && geometry.leftBlocked) {
    return plan([
      event("WALL", "FRONT", geometry.frontDistance, 0, {
        emphasis: "secondary",
      }),
      event("OPENING", "RIGHT", geometry.rightDistance, 175),
    ]);
  }

  if (geometry.frontBlocked) {
    return plan([event("WALL", "FRONT", geometry.frontDistance, 0)]);
  }

  const closestSide =
    geometry.leftDistance <= geometry.rightDistance
      ? { sector: "LEFT" as const, distance: geometry.leftDistance }
      : { sector: "RIGHT" as const, distance: geometry.rightDistance };
  if (closestSide.distance < 0.34) {
    return plan([event("WALL", closestSide.sector, closestSide.distance, 0)]);
  }

  if (geometry.geometryType === "LEFT_TURN") {
    return plan([event("OPENING", "LEFT", geometry.leftDistance, 0)]);
  }
  if (geometry.geometryType === "RIGHT_TURN") {
    return plan([event("OPENING", "RIGHT", geometry.rightDistance, 0)]);
  }

  return plan([event("OPENING", "FRONT", geometry.frontDistance, 0)]);
}

export class NavigationPulseScheduler {
  private lastScanAt = -Infinity;
  private activeUntil = -Infinity;
  private suppressedUntil = -Infinity;
  private lastFacing: Exclude<FacingDirection, "idle"> | null = null;

  reset(): void {
    this.lastScanAt = -Infinity;
    this.activeUntil = -Infinity;
    this.suppressedUntil = -Infinity;
    this.lastFacing = null;
  }

  suppressUntil(timestamp: number): void {
    this.suppressedUntil = Math.max(this.suppressedUntil, timestamp);
  }

  next(
    now: number,
    geometry: LocalGeometryState,
    moving: boolean,
  ): NavigationSchedulerDecision {
    const orientationChanged =
      this.lastFacing !== null && this.lastFacing !== geometry.facing;
    this.lastFacing = geometry.facing;
    if (orientationChanged) {
      this.lastScanAt = -Infinity;
      this.activeUntil = -Infinity;
    }

    const veryCloseFront = geometry.frontBlocked && geometry.frontDistance < 0.78;
    const interval = veryCloseFront ? 360 : moving ? 500 : 1_150;
    if (
      now < this.suppressedUntil ||
      now < this.activeUntil + 55 ||
      now - this.lastScanAt < interval
    ) {
      return { orientationChanged, plan: null };
    }

    const cuePlan = createNavigationCuePlan(geometry);
    this.lastScanAt = now;
    this.activeUntil = now + cuePlan.durationMs;
    return { orientationChanged, plan: cuePlan };
  }
}
