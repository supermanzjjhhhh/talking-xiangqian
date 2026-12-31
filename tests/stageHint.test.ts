import { describe, expect, it } from "vitest";
import { getStageHintText } from "../src/avatar/controls";

describe("getStageHintText", () => {
  it("returns 2D tap-only hint without drag or zoom copy when orbitCamera is false", () => {
    const hint = getStageHintText(false);
    expect(hint).not.toContain("拖拽");
    expect(hint).not.toContain("缩放");
    expect(hint).toContain("帽子");
    expect(hint).toContain("眼镜");
    expect(hint).toContain("T恤");
    expect(hint).toContain("小白鞋");
  });

  it("returns 3D rotation, zoom, and tap hint when orbitCamera is true", () => {
    const hint = getStageHintText(true);
    expect(hint).toContain("拖拽");
    expect(hint).toContain("旋转");
    expect(hint).toContain("缩放");
    expect(hint).toContain("帽子");
    expect(hint).toContain("眼镜");
    expect(hint).toContain("T恤");
    expect(hint).toContain("小白鞋");
  });
});
