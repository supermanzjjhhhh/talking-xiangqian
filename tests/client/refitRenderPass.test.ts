// @vitest-environment jsdom
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRefit } from "../../src/character3d/refit";
import { CharacterStage3D } from "../../src/character3d/stage3d";

const MORPH_CHANNELS = [
  "blink_L",
  "blink_R",
  "browUp_L",
  "browUp_R",
  "smile_L",
  "smile_R",
  "jawOpen",
  "frown_L",
  "frown_R",
  "pout",
] as const;

function makeSkinnedMesh(name: string, skeleton: THREE.Skeleton, options?: { morphs?: boolean; map?: THREE.Texture }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), 3),
  );
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));

  const material = new THREE.MeshStandardMaterial({
    name: `${name}_mat`,
    ...(options?.map ? { map: options.map } : {}),
  });
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.name = name;
  mesh.bind(skeleton);

  if (options?.morphs) {
    mesh.morphTargetDictionary = Object.fromEntries(MORPH_CHANNELS.map((channel, index) => [channel, index]));
    mesh.morphTargetInfluences = new Array(MORPH_CHANNELS.length).fill(0);
  }
  return mesh;
}

function buildSyntheticRefitScene() {
  const root = new THREE.Group();
  const spine = new THREE.Bone();
  spine.name = "spine";
  const chest = new THREE.Bone();
  chest.name = "chest";
  const neck = new THREE.Bone();
  neck.name = "neck";
  const head = new THREE.Bone();
  head.name = "head";
  const eyeL = new THREE.Bone();
  eyeL.name = "eyeL";
  const eyeR = new THREE.Bone();
  eyeR.name = "eyeR";

  spine.add(chest);
  chest.add(neck);
  neck.add(head);
  head.add(eyeL, eyeR);
  root.add(spine);

  const skeleton = new THREE.Skeleton([spine, chest, neck, head, eyeL, eyeR]);
  const hairTexture = new THREE.Texture();

  const meshes = [
    makeSkinnedMesh("hair_ribbons", skeleton, { map: hairTexture }),
    makeSkinnedMesh("head_skin", skeleton, { morphs: true }),
    makeSkinnedMesh("body_skin", skeleton),
    makeSkinnedMesh("torso_tshirt", skeleton),
    makeSkinnedMesh("shorts_chino", skeleton),
    makeSkinnedMesh("hat_cap", skeleton),
    makeSkinnedMesh("bag_strap", skeleton),
    makeSkinnedMesh("ear_L", skeleton),
    makeSkinnedMesh("glasses_lens", skeleton),
    makeSkinnedMesh("glasses_frame", skeleton),
    makeSkinnedMesh("shoe_L", skeleton),
  ];
  for (const mesh of meshes) {
    root.add(mesh);
  }

  return { root, hairTexture };
}

function installMockCanvas2D() {
  const gradient = { addColorStop: vi.fn() };
  const ctx2d = {
    createRadialGradient: vi.fn(() => gradient),
    fillStyle: "",
    fillRect: vi.fn(),
  };
  return vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((contextId: string) => {
    if (contextId === "2d") return ctx2d as unknown as CanvasRenderingContext2D;
    return null;
  }) as HTMLCanvasElement["getContext"]);
}

describe("refit 单 Pass 发丝与阴影减负回归测试", () => {
  beforeEach(() => {
    installMockCanvas2D();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("加载 refit 模型时不会克隆全分辨率 hair_core，且高面数网格均未开启逐帧 castShadow", async () => {
    const { root, hairTexture } = buildSyntheticRefitScene();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })),
    );
    vi.spyOn(GLTFLoader.prototype, "parseAsync").mockResolvedValue({
      scene: root,
      parser: {
        json: { textures: [] },
        getDependencies: vi.fn(async () => []),
      },
    } as never);

    const rig = await loadRefit("/models/private/character.glb", new AbortController().signal);

    // 1. 不应存在 hair_core 克隆网格，hair_ribbons 采用单 Pass alpha-tested 材质
    expect(rig.root.getObjectByName("hair_core")).toBeUndefined();
    const hairMeshes: THREE.Mesh[] = [];
    const shadowCasters: string[] = [];
    const shadowReceivers: string[] = [];
    const contactShadowPlanes: THREE.Mesh[] = [];

    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.name.startsWith("hair_")) hairMeshes.push(obj);
      if (obj.castShadow) shadowCasters.push(obj.name);
      if (obj.receiveShadow) shadowReceivers.push(obj.name);
      if (obj.geometry instanceof THREE.PlaneGeometry) contactShadowPlanes.push(obj);
    });

    expect(hairMeshes).toHaveLength(1);
    expect(hairMeshes[0].name).toBe("hair_ribbons");
    const hairMat = hairMeshes[0].material as THREE.MeshBasicMaterial;
    expect(hairMat).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(hairMat.map).toBe(hairTexture);
    expect(hairMat.transparent).toBe(false);
    expect(hairMat.depthWrite).toBe(true);
    expect(hairMat.alphaTest).toBeGreaterThan(0);
    expect(hairMat.alphaToCoverage).toBe(true);
    expect(hairMat.side).toBe(THREE.DoubleSide);
    expect(hairMat.toneMapped).toBe(false);

    // 2. 高面数角色网格均不开启逐帧实时阴影投射与接收
    expect(shadowCasters).toEqual([]);
    expect(shadowReceivers).toEqual([]);

    // 3. 保留地面接触阴影、程序化面部遮蔽（portraitShading）与耳部混合（blendEar）
    expect(contactShadowPlanes).toHaveLength(2);
    for (const plane of contactShadowPlanes) {
      const mat = plane.material as THREE.MeshBasicMaterial;
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
    }

    const headSkin = rig.root.getObjectByName("head_skin") as THREE.SkinnedMesh;
    const headMat = headSkin.material as THREE.MeshStandardMaterial;
    const mockShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: "#include <begin_vertex>",
      fragmentShader: "#include <opaque_fragment>",
    };
    headMat.onBeforeCompile(mockShader as never, {} as never);
    expect(mockShader.uniforms.hasHat?.value).toBe(true);
    expect(mockShader.fragmentShader).toContain("hasHat");

    const earMesh = rig.root.getObjectByName("ear_L") as THREE.SkinnedMesh;
    const earMat = earMesh.material as THREE.MeshStandardMaterial;
    expect(earMat.transparent).toBe(true);
    expect(earMat.side).toBe(THREE.FrontSide);
    const earShader = {
      uniforms: {},
      vertexShader: "#include <begin_vertex>",
      fragmentShader: "#include <opaque_fragment>",
    };
    earMat.onBeforeCompile(earShader as never, {} as never);
    expect(earShader.fragmentShader).toContain("joinMask");

    // 4. 命中区、配饰切换与面部形态键驱动保持完整兼容
    expect(hairMeshes[0].userData.hitZone).toBe("head");
    expect(headSkin.userData.hitZone).toBe("face");
    expect(rig.root.getObjectByName("torso_tshirt")?.userData.hitZone).toBe("body");
    expect(rig.root.getObjectByName("shoe_L")?.userData.hitZone).toBe("feet");

    expect(rig.availableAccessories).toEqual(["hat", "glasses", "bag"]);
    rig.setAccessories({ hat: false, glasses: false, bag: false });
    expect(rig.root.getObjectByName("hat_cap")?.visible).toBe(false);
    expect(rig.root.getObjectByName("glasses_lens")?.visible).toBe(false);
    expect(rig.root.getObjectByName("bag_strap")?.visible).toBe(false);
    expect(mockShader.uniforms.hasHat?.value).toBe(false);

    rig.update({
      emotion: "laugh",
      mouthOpen: 0.65,
      blink: 0.4,
      lookX: 0.2,
      lookY: -0.1,
      isSpeaking: true,
      isTomRepeating: false,
      isBlocked: false,
      tapImpulse: 0,
      time: 0.5,
      dt: 1 / 60,
    });
    expect(headSkin.morphTargetInfluences![headSkin.morphTargetDictionary!.jawOpen]).toBe(0.65);
    expect(headSkin.morphTargetInfluences![headSkin.morphTargetDictionary!.blink_L]).toBe(0.4);
    expect(headSkin.morphTargetInfluences![headSkin.morphTargetDictionary!.smile_L]).toBeGreaterThan(0);

    rig.dispose();
  });

  it("CharacterStage3D 布光不启用主光源逐帧阴影投射", () => {
    const stage = new CharacterStage3D("/models/private/character.glb");
    // 通过内部 setupLighting 验证场景光源均未开启 castShadow
    (stage as unknown as { setupLighting: () => void }).setupLighting();
    const scene = (stage as unknown as { scene: THREE.Scene }).scene;
    const keyLight = (stage as unknown as { keyLight?: THREE.DirectionalLight }).keyLight;

    expect(keyLight).toBeInstanceOf(THREE.DirectionalLight);
    expect(keyLight?.castShadow).toBe(false);

    const lights: THREE.Light[] = [];
    scene.traverse((obj) => {
      if (obj instanceof THREE.Light) lights.push(obj);
    });
    expect(lights.length).toBeGreaterThanOrEqual(4);
    expect(lights.every((light) => light.castShadow === false)).toBe(true);
  });
});
