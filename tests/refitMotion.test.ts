import { existsSync, readFileSync } from "node:fs";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createRefitMotion } from "../src/character3d/refitMotion";

type Motion = ReturnType<typeof createRefitMotion>;
type State = Parameters<Motion["update"]>[0];
const idle: State = {
  emotion: "idle", mouthOpen: 0, blink: 0, lookX: 0, lookY: 0,
  isSpeaking: false, isTomRepeating: false, isBlocked: false,
  time: 0, dt: 1 / 60, tapImpulse: 0,
};
let root: THREE.Group;
let motion: Motion;
const node = (name: string) => root.getObjectByName(name)!;
const mesh = (name: string) => node(name) as THREE.SkinnedMesh;
const weight = (name: string) => {
  const face = mesh("head_skin");
  return face.morphTargetInfluences![face.morphTargetDictionary![name]];
};
const refitAssetPath = "public/models/private/character.glb";
const hasRefitAsset = existsSync(refitAssetPath);
const itRefit = hasRefitAsset ? it : it.skip;

beforeAll(async () => {
  if (!hasRefitAsset) return;
  const data = readFileSync(refitAssetPath);
  // Exercise the exported skeleton, geometry and morphs without a DOM or image decoder.
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "skipTextureDecoding",
    loadTexture: async () => new THREE.Texture(),
  }));
  root = (await loader.parseAsync(new Uint8Array(data).buffer, "")).scene;
});

beforeEach(() => {
  root.updateMatrixWorld(true);
  motion = createRefitMotion(root);
});
afterEach(() => motion.dispose());

itRefit("drives all seven exported channels and leaves speech and blink timing to the caller", () => {
  const face = mesh("head_skin");
  const basis = face.geometry.getAttribute("position");
  const state = { ...idle, emotion: "laugh", mouthOpen: 0.73, blink: 0.62 } as const;
  motion.update(state);
  expect(weight("jawOpen")).toBe(0.73);
  for (const side of ["L", "R"]) {
    expect(weight("blink_" + side)).toBe(0.62);
    expect(weight("smile_" + side)).toBeGreaterThan(0.5);
    expect(weight("browUp_" + side)).toBeGreaterThan(0);
  }
  motion.update({ ...state, isSpeaking: true, blink: 0, mouthOpen: 0 });
  expect(weight("jawOpen")).toBe(0);
  expect(weight("blink_L")).toBe(0);
  expect(weight("blink_R")).toBe(0);
  expect(face.geometry.getAttribute("position")).toBe(basis);
  expect(face.morphTargetInfluences!.length).toBeGreaterThanOrEqual(7);
});

itRefit.each([1, -1])("looks in the requested direction from the GLB eye pivots (%i)", sign => {
  for (const [bone, eye] of [["eyeL", "eye_left"], ["eyeR", "eye_right"]]) {
    const center = mesh(eye).geometry.boundingBox!.getCenter(new THREE.Vector3());
    const pivot = node(bone).getWorldPosition(new THREE.Vector3());
    expect(pivot.distanceTo(center)).toBeLessThan(0.00001);
  }
  motion.update({ ...idle, lookX: sign, lookY: sign });
  for (const name of ["eyeL", "eyeR", "head", "neck"]) {
    const forward = new THREE.Vector3(0, 0, 1);
    if (name.startsWith("eye")) forward.set(0, 1, 0);
    forward.applyQuaternion(node(name).quaternion);
    expect(forward.x * sign).toBeGreaterThan(0);
    expect(forward.y * sign).toBeGreaterThan(0);
    expect(forward.z).toBeGreaterThan(0.98);
  }
});

itRefit("blends expression changes once per frame and can resample a frozen pose", () => {
  motion.update(idle);
  const talking = { ...idle, emotion: "talk", isSpeaking: true, time: idle.dt } as const;
  motion.update(talking);
  const smile = weight("smile_L");
  expect(smile).toBeGreaterThan(0);
  motion.update({ ...talking, emotion: "laugh" });
  expect(weight("smile_L")).toBeGreaterThan(smile);
  motion.update(talking);
  expect(weight("smile_L")).toBe(smile);
  motion.update({ ...talking, time: 2 * idle.dt });
  expect(weight("smile_L")).toBeGreaterThan(smile);
  motion.update({ ...idle, emotion: "laugh", isBlocked: true, isTomRepeating: true });
  expect(weight("smile_L")).toBe(0);
  expect(weight("browUp_R")).toBeGreaterThan(weight("browUp_L"));
});

itRefit.each(["idle", "surprised"] as const)("keeps each lash aligned with both lid rims during a %s blink", emotion => {
  function height(name: string, index: number) {
    const part = mesh(name);
    const vertex = part.getVertexPosition(index, new THREE.Vector3());
    return node("head").worldToLocal(part.localToWorld(vertex)).y;
  }
  // Corresponding central lash root and upper/lower rim vertices in the source GLB.
  for (const [lash, upper, lower] of [["lashes_0", 38120, 38555], ["lashes_1", 39752, 39423]] as const) {
    const samples = [0, 0.5, 1].map(blink => {
      motion.update({ ...idle, emotion, blink, lookX: 1, lookY: -1 });
      root.updateMatrixWorld(true);
      return height(lash, 1638);
    });
    expect(samples[0] - samples[1]).toBeGreaterThan(0.003);
    expect(samples[1] - samples[2]).toBeGreaterThan(0.003);
    const seam = (height("head_skin", upper) + height("head_skin", lower)) / 2;
    expect(Math.abs(samples[2] - seam)).toBeLessThan(0.0002);
    expect(height(lash, 1675)).toBeLessThan(samples[2]);
  }
});

itRefit("breathes, reacts to taps and settles back to idle without moving the root or feet", () => {
  const pose = (name: string) => node(name).quaternion.clone();
  const base = root.position.clone(), foot = pose("footL");
  motion.update({ ...idle, time: 1 });
  expect(pose("spine").angleTo(new THREE.Quaternion())).toBeGreaterThan(0.001);
  const chest = pose("chest");
  motion.update({ ...idle, time: 1 + idle.dt, tapImpulse: 1 });
  expect(pose("chest").angleTo(chest)).toBeGreaterThan(0.0005);
  for (let i = 2; i <= 180; i++) motion.update({ ...idle, time: 1 + i * idle.dt });
  const settled = pose("head");
  motion.dispose();
  motion = createRefitMotion(root);
  motion.update({ ...idle, time: 4 });
  expect(pose("head").angleTo(settled)).toBeLessThan(0.000001);
  expect(root.position).toEqual(base);
  expect(pose("footL")).toEqual(foot);
});

itRefit("bounds extreme inputs, does not accumulate transforms and restores the original instance", () => {
  motion.dispose();
  const lash = mesh("lashes_0"), original = lash.geometry, material = lash.material;
  const bones = ["spine", "chest", "neck", "head", "eyeL", "eyeR"].map(node);
  const pose = () => bones.map(bone => [...bone.position.toArray(), ...bone.quaternion.toArray()]);
  const rest = pose();
  motion = createRefitMotion(root);
  const state: State = {
    ...idle, time: 7, dt: 0.05, blink: 2, mouthOpen: -1, lookX: -3, lookY: 3,
    emotion: "surprised", tapImpulse: 2, isTomRepeating: true,
  };
  motion.update(state);
  const first = pose();
  for (let frame = 0; frame < 1000; frame++) motion.update(state);
  expect(pose()).toEqual(first);
  expect(weight("jawOpen")).toBe(0);
  expect(weight("blink_L")).toBe(1);
  expect(mesh("head_skin").morphTargetInfluences!.every(w => w >= 0 && w <= 1)).toBe(true);
  expect(lash.geometry).not.toBe(original);
  expect(original.morphAttributes.position).toBeUndefined();
  expect(lash.material).toBe(material);
  motion.dispose();
  motion.update(state);
  expect(pose()).toEqual(rest);
  expect(lash.geometry).toBe(original);
  expect(lash.morphTargetInfluences).toBeUndefined();
  expect(mesh("head_skin").morphTargetInfluences!.every(w => w === 0)).toBe(true);
});
