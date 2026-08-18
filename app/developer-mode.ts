import type { NearbyWalls } from "./audio/CardinalAudioNavigation";

export function shouldToggleDeveloperMode(
  key: string,
  shiftKey: boolean,
  isRepeat: boolean,
  isTextEntryTarget: boolean,
): boolean {
  return (
    shiftKey &&
    !isRepeat &&
    !isTextEntryTarget &&
    key.toLowerCase() === "d"
  );
}

export function formatNearbyWalls(walls: NearbyWalls): string {
  return (["NORTH", "EAST", "SOUTH", "WEST"] as const)
    .map((direction) => {
      const wall = walls[direction];
      const distance = wall.distance === null ? "OPEN" : wall.distance.toFixed(2);
      return `${direction[0]}:${distance}`;
    })
    .join(" · ");
}
