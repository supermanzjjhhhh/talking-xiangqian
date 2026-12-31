// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ACTIVE_PARTICLES,
  MAX_SEASONAL_BURST_ELEMENTS,
  spawnCoinRain,
  spawnFireworkBurst,
  spawnMilkTeaRain,
  spawnRedPacketRain,
  spawnTapBurst,
} from "../../src/particles";

describe("particles active node cap", () => {
  let layer: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    layer = document.createElement("div");
    layer.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 400,
        bottom: 600,
        width: 400,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(layer);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    layer.remove();
  });

  it("caps active particle nodes across repeated coin rain, milk tea rain, and tap bursts", () => {
    for (let i = 0; i < 10; i++) {
      spawnCoinRain(layer, 28);
      expect(layer.childElementCount).toBeLessThanOrEqual(MAX_ACTIVE_PARTICLES);
    }

    for (let i = 0; i < 10; i++) {
      spawnMilkTeaRain(layer, 14);
      expect(layer.childElementCount).toBeLessThanOrEqual(MAX_ACTIVE_PARTICLES);
    }

    expect(layer.querySelectorAll(".fx-milktea").length).toBeGreaterThan(0);

    for (let i = 0; i < 12; i++) {
      spawnTapBurst(layer, 120, 200, "#f4c542");
      expect(layer.childElementCount).toBeLessThanOrEqual(MAX_ACTIVE_PARTICLES);
    }

    expect(layer.querySelectorAll(".fx-ripple").length).toBeGreaterThan(0);

    // After lifetimes elapse, all particles clean up cleanly
    vi.advanceTimersByTime(5000);
    expect(layer.childElementCount).toBe(0);
  });

  it("caps seasonal firework burst and red packet rain at <= 30 elements per trigger and cleans up", () => {
    spawnFireworkBurst(layer, 50);
    expect(layer.querySelectorAll(".fx-firework").length).toBe(MAX_SEASONAL_BURST_ELEMENTS);
    expect(layer.childElementCount).toBeLessThanOrEqual(MAX_SEASONAL_BURST_ELEMENTS);

    vi.advanceTimersByTime(5000);
    expect(layer.childElementCount).toBe(0);

    spawnRedPacketRain(layer, 50);
    expect(layer.querySelectorAll(".fx-redpacket").length).toBe(MAX_SEASONAL_BURST_ELEMENTS);
    expect(layer.childElementCount).toBeLessThanOrEqual(MAX_SEASONAL_BURST_ELEMENTS);

    vi.advanceTimersByTime(5000);
    expect(layer.childElementCount).toBe(0);
  });
});
