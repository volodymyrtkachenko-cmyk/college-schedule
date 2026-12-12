const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

test("motion helpers clamp stagger indices safely", () => {
  const motionMod = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));

  assert.equal(motionMod.clampStaggerIndex(-2), 0);
  assert.equal(motionMod.clampStaggerIndex(0), 0);
  assert.equal(motionMod.clampStaggerIndex(3.8), 3);
  assert.equal(motionMod.clampStaggerIndex(8, 5), 5);
  assert.equal(motionMod.clampStaggerIndex(Number.NaN), 0);
});

test("resolveNetDirection resolves forward/backward across day indices and ISO dates", () => {
  const motionMod = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));

  assert.equal(motionMod.resolveNetDirection(0, 3), 1);
  assert.equal(motionMod.resolveNetDirection(4, 1), -1);
  assert.equal(motionMod.resolveNetDirection(2, 2), 0);

  assert.equal(motionMod.resolveNetDirection("2026-11-18", "2026-11-20"), 1);
  assert.equal(motionMod.resolveNetDirection("2026-11-20", "2026-11-17"), -1);
  assert.equal(motionMod.resolveNetDirection("2026-11-18", "2026-11-18"), 0);
  assert.equal(motionMod.resolveNetDirection(null, "2026-11-18"), 0);
});

test("motion curve constants match calm non-overshooting desktop-panel standard", () => {
  const motionMod = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));

  assert.deepEqual([...motionMod.EASE_SMOOTH], [0.22, 1, 0.36, 1]);
  assert.deepEqual([...motionMod.EASE_EXIT], [0.32, 0, 0.24, 1]);
  assert.equal(motionMod.DURATION_FAST, 0.15);
  assert.equal(motionMod.DURATION_BASE, 0.24);
  assert.equal(motionMod.DURATION_PANEL, 0.34);
  assert.equal(motionMod.DURATION_SHELL, 0.46);
});

test("computeMobileSwipeEntryOffset produces continuous directional handoff offsets", () => {
  const motionMod = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));

  assert.equal(motionMod.computeMobileSwipeEntryOffset(0, -40), 0);
  assert.equal(motionMod.computeMobileSwipeEntryOffset(1, 0), 22);
  assert.equal(motionMod.computeMobileSwipeEntryOffset(-1, 0), -22);

  const forwardFromDrag = motionMod.computeMobileSwipeEntryOffset(1, -50);
  const forwardFromDeepDrag = motionMod.computeMobileSwipeEntryOffset(1, -110);
  assert.ok(forwardFromDrag >= 28 && forwardFromDrag <= 72);
  assert.ok(forwardFromDrag > forwardFromDeepDrag);

  const backwardFromDrag = motionMod.computeMobileSwipeEntryOffset(-1, 50);
  assert.ok(backwardFromDrag <= -28 && backwardFromDrag >= -72);
});

test("computeDaySwitchChoreography returns directional handoff and shrinking/expanding state", () => {
  const motionMod = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));

  assert.equal(motionMod.DESKTOP_DAY_EXIT_MS, 180);
  assert.equal(motionMod.DESKTOP_DAY_EXIT_STAGGER_MS, 12);
  assert.equal(motionMod.DESKTOP_DAY_ENTER_DELAY_MS, 65);
  assert.equal(motionMod.DESKTOP_DAY_ENTER_MS, 340);
  assert.equal(motionMod.DESKTOP_DAY_ENTER_STAGGER_MS, 18);
  assert.equal(motionMod.DESKTOP_DAY_STAGE_HEIGHT_MS, 420);
  assert.equal(motionMod.DESKTOP_DAY_EXIT_CLEANUP_MS, 250);

  const tuesdayToWednesday = motionMod.computeDaySwitchChoreography(5, 3, 1);
  assert.equal(tuesdayToWednesday.normalizedDir, 1);
  assert.equal(tuesdayToWednesday.exitOffsetPx, -28);
  assert.equal(tuesdayToWednesday.enterOffsetPx, 28);
  assert.equal(tuesdayToWednesday.isShrinking, true);
  assert.equal(tuesdayToWednesday.isExpanding, false);
  assert.equal(tuesdayToWednesday.exitCleanupMs, 250);
  assert.equal(tuesdayToWednesday.stageHeightDurationMs, 420);

  const wednesdayToTuesday = motionMod.computeDaySwitchChoreography(3, 5, -1);
  assert.equal(wednesdayToTuesday.normalizedDir, -1);
  assert.equal(wednesdayToTuesday.exitOffsetPx, 28);
  assert.equal(wednesdayToTuesday.enterOffsetPx, -28);
  assert.equal(wednesdayToTuesday.isShrinking, false);
  assert.equal(wednesdayToTuesday.isExpanding, true);
});

test("day swipes distinguish a flick from scrolling, a pause or a direction reversal", () => {
  const { daySwipeDirection } = loadTsModule(path.resolve(__dirname, "../lib/motion.ts"));
  assert.equal(daySwipeDirection(-25, 3, 100, -0.2), 1);
  assert.equal(daySwipeDirection(50, 4, 700, 0), -1);
  assert.equal(daySwipeDirection(-45, 50, 100, -1), 0);
  assert.equal(daySwipeDirection(21, 0, 600, 0), 0);
  assert.equal(daySwipeDirection(21, 0, 600, -1), 0);
  assert.equal(daySwipeDirection(21, 0, 600, 1), -1);
});
