import assert from "node:assert/strict";
import test from "node:test";
import {
  canEmitEcho,
  canOccupyCircle,
  isGameplayKey,
  movementInputFromKeys,
  normalizeMovementInput,
  resolvePlayerMovement,
  shouldRegisterCollision,
  shouldSuppressGameplayKey,
  shouldTriggerEchoKey,
} from "../app/gameplay-robustness.ts";

test("WASD and arrow keys resolve to the same movement input", () => {
  assert.deepEqual(movementInputFromKeys(new Set(["w", "d"])), { x: 1, y: -1 });
  assert.deepEqual(
    movementInputFromKeys(new Set(["arrowup", "arrowright"])),
    { x: 1, y: -1 },
  );
  assert.deepEqual(movementInputFromKeys(new Set(["a", "d", "w", "s"])), { x: 0, y: 0 });
});

test("diagonal movement is normalized to the same speed as cardinal movement", () => {
  const cardinal = normalizeMovementInput({ x: 1, y: 0 });
  const diagonal = normalizeMovementInput({ x: 1, y: 1 });
  assert.equal(Math.hypot(cardinal.x, cardinal.y), 1);
  assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.y) - 1) < 1e-12);
});

test("circle collision and axis-separated resolution prevent corner clipping", () => {
  const blocked = (x: number, y: number) => x === 2 && y === 1;
  const canOccupy = (x: number, y: number) => canOccupyCircle(x, y, 0.22, blocked);
  const result = resolvePlayerMovement(
    { x: 1.76, y: 1.76 },
    { x: 1, y: -1 },
    0.1,
    canOccupy,
  );

  assert.equal(result.blockedX, true);
  assert.equal(result.blockedY, false);
  assert.equal(result.position.x, 1.76);
  assert.ok(result.position.y < 1.76);
  assert.equal(canOccupy(result.position.x, result.position.y), true);
});

test("Echo fires once per key press and remains state/cooldown gated", () => {
  assert.equal(shouldTriggerEchoKey(false, false), true);
  assert.equal(shouldTriggerEchoKey(true, true), false);
  assert.equal(shouldTriggerEchoKey(false, true), false);
  assert.equal(canEmitEcho("PLAYING", 2_000, 0, 2_000), true);
  assert.equal(canEmitEcho("PLAYING", 1_999, 0, 2_000), false);
  assert.equal(canEmitEcho("PAUSED", 5_000, 0, 2_000), false);
});

test("collision feedback is throttled and gameplay keys are identifiable", () => {
  assert.equal(shouldRegisterCollision(319, 0, 320), false);
  assert.equal(shouldRegisterCollision(320, 0, 320), true);
  for (const key of ["w", "a", "s", "d", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "]) {
    assert.equal(isGameplayKey(key), true);
  }
  assert.equal(isGameplayKey("Tab"), false);
});

test("gameplay keys cannot scroll active game surfaces but UI controls remain accessible", () => {
  assert.equal(shouldSuppressGameplayKey("PLAYING", "ArrowDown", false), true);
  assert.equal(shouldSuppressGameplayKey("PAUSED", " ", false), true);
  assert.equal(shouldSuppressGameplayKey("TUTORIAL", "ArrowUp", false), true);
  assert.equal(shouldSuppressGameplayKey("PLAYING", "ArrowDown", true), false);
  assert.equal(shouldSuppressGameplayKey("MENU", "ArrowDown", false), false);
  assert.equal(shouldSuppressGameplayKey("VICTORY", " ", false), false);
});
