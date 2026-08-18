import type { FacingDirection } from "./AudioManager";

export type ObstacleProbeDirection =
  | "front"
  | "front-left"
  | "front-right"
  | "left"
  | "right";

export interface ObstacleProbe {
  direction: ObstacleProbeDirection;
  distance: number;
  hitPosition: { x: number; y: number };
  proximity: number;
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

const PROBE_ANGLES: Array<{
  direction: ObstacleProbeDirection;
  radians: number;
}> = [
  { direction: "front", radians: 0 },
  { direction: "front-left", radians: -Math.PI / 4 },
  { direction: "front-right", radians: Math.PI / 4 },
  { direction: "left", radians: -Math.PI / 2 },
  { direction: "right", radians: Math.PI / 2 },
];

const DIRECTION_BIAS: Record<ObstacleProbeDirection, number> = {
  front: 0.12,
  left: 0.04,
  right: 0.04,
  "front-left": 0,
  "front-right": 0,
};

function probeFamily(direction: ObstacleProbeDirection): "front" | "left" | "right" {
  if (direction.includes("left")) return "left";
  if (direction.includes("right")) return "right";
  return "front";
}

function refineWallHit(
  origin: Vector,
  ray: Vector,
  clearDistance: number,
  blockedDistance: number,
  isBlocked: (cellX: number, cellY: number) => boolean,
): number {
  let clear = clearDistance;
  let blocked = blockedDistance;
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const midpoint = (clear + blocked) / 2;
    const x = origin.x + ray.x * midpoint;
    const y = origin.y + ray.y * midpoint;
    if (isBlocked(Math.floor(x), Math.floor(y))) blocked = midpoint;
    else clear = midpoint;
  }
  return blocked;
}

/**
 * Casts deterministic rays through the existing maze grid. A missing result
 * means that direction has no blocking geometry within the audible range.
 */
export function probeDirectionalObstacles(
  origin: Vector,
  facing: Exclude<FacingDirection, "idle">,
  isBlocked: (cellX: number, cellY: number) => boolean,
  maxDistance = 4.5,
): ObstacleProbe[] {
  const forward = FORWARD_VECTORS[facing];
  const right = { x: -forward.y, y: forward.x };
  const step = 0.09;
  const startDistance = 0.24;
  const results: ObstacleProbe[] = [];

  for (const probe of PROBE_ANGLES) {
    const cos = Math.cos(probe.radians);
    const sin = Math.sin(probe.radians);
    const ray = {
      x: forward.x * cos + right.x * sin,
      y: forward.y * cos + right.y * sin,
    };

    let previousDistance = 0;
    for (let distance = startDistance; distance <= maxDistance; distance += step) {
      const x = origin.x + ray.x * distance;
      const y = origin.y + ray.y * distance;
      if (!isBlocked(Math.floor(x), Math.floor(y))) {
        previousDistance = distance;
        continue;
      }

      const hitDistance = refineWallHit(
        origin,
        ray,
        previousDistance,
        distance,
        isBlocked,
      );
      results.push({
        direction: probe.direction,
        distance: hitDistance,
        hitPosition: {
          x: origin.x + ray.x * hitDistance,
          y: origin.y + ray.y * hitDistance,
        },
        proximity: Math.max(0, Math.min(1, 1 - hitDistance / maxDistance)),
      });
      break;
    }
  }

  return results;
}

/**
 * Keeps the soundscape sparse: retain the strongest cue, then prefer a cue
 * from another side so near-parallel corridor walls remain distinguishable.
 */
export function selectInformativeObstacleProbes(
  probes: ObstacleProbe[],
  limit = 2,
  preferredDirections: ObstacleProbeDirection[] = [],
): ObstacleProbe[] {
  const audible = probes
    .filter((probe) => probe.proximity >= 0.18)
    .sort((a, b) => {
      const aScore = a.proximity + DIRECTION_BIAS[a.direction];
      const bScore = b.proximity + DIRECTION_BIAS[b.direction];
      const aStableScore =
        aScore + (preferredDirections.includes(a.direction) ? 0.055 : 0);
      const bStableScore =
        bScore + (preferredDirections.includes(b.direction) ? 0.055 : 0);
      return bStableScore - aStableScore;
    });

  if (audible.length <= 1 || limit <= 1) return audible.slice(0, limit);

  const selected = [audible[0]];
  const firstFamily = probeFamily(audible[0].direction);
  const differentSide = audible.find(
    (probe) => probeFamily(probe.direction) !== firstFamily,
  );
  if (differentSide) selected.push(differentSide);
  else selected.push(audible[1]);
  return selected.slice(0, limit);
}

/**
 * Dampens small frame-to-frame changes without hiding a newly discovered
 * surface. Approaching walls update faster than receding walls.
 */
export function stabilizeObstacleProbes(
  probes: ObstacleProbe[],
  previousProbes: ObstacleProbe[],
): ObstacleProbe[] {
  const previousByDirection = new Map(
    previousProbes.map((probe) => [probe.direction, probe]),
  );

  return probes.map((probe) => {
    const previous = previousByDirection.get(probe.direction);
    if (!previous || Math.abs(previous.distance - probe.distance) > 1.35) {
      return probe;
    }

    const currentWeight = probe.distance < previous.distance ? 0.68 : 0.44;
    const previousWeight = 1 - currentWeight;
    return {
      ...probe,
      distance:
        previous.distance * previousWeight + probe.distance * currentWeight,
      proximity:
        previous.proximity * previousWeight + probe.proximity * currentWeight,
      hitPosition: {
        x:
          previous.hitPosition.x * previousWeight +
          probe.hitPosition.x * currentWeight,
        y:
          previous.hitPosition.y * previousWeight +
          probe.hitPosition.y * currentWeight,
      },
    };
  });
}
