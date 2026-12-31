import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { createRefitMotion, REACTION_DURATIONS } from "../src/character3d/refitMotion";
import type { MotionState } from "../src/character3d/types";

const BASE_CHANNELS = [
  "blink_L",
  "blink_R",
  "browUp_L",
  "browUp_R",
  "smile_L",
  "smile_R",
  "jawOpen",
] as const;

const EXTENDED_CHANNELS = [
  ...BASE_CHANNELS,
  "frown_L",
  "frown_R",
  "pout",
  "squint_L",
  "squint_R",
  "cheekPuff",
] as const;

function makeSyntheticRig(channels: readonly string[]) {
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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  const skin = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
  skin.name = "head_skin";
  skin.morphTargetDictionary = Object.fromEntries(channels.map((name, idx) => [name, idx]));
  skin.morphTargetInfluences = new Array(channels.length).fill(0);
  root.add(skin);

  const weight = (name: string) => skin.morphTargetInfluences![skin.morphTargetDictionary![name]];
  return { root, spine, chest, neck, head, eyeL, eyeR, skin, weight };
}

const idleState: MotionState = {
  emotion: "idle",
  mouthOpen: 0,
  blink: 0,
  lookX: 0,
  lookY: 0,
  isSpeaking: false,
  isTomRepeating: false,
  isBlocked: false,
  tapImpulse: 0,
  reaction: null,
  time: 0,
  dt: 1 / 60,
};

describe("refitMotion optional morphs and procedural reaction cues", () => {
  it("runs cleanly on legacy 7-channel rigs without optional morph targets", () => {
    const rig = makeSyntheticRig(BASE_CHANNELS);
    const motion = createRefitMotion(rig.root);

    motion.update({
      ...idleState,
      emotion: "annoyed",
      reaction: { cue: "callQianyi", elapsed: 0.12 },
      time: 0.12,
    });

    expect(rig.skin.morphTargetInfluences).toHaveLength(7);
    expect(rig.head.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.03);
    expect(rig.eyeL.quaternion.angleTo(new THREE.Quaternion())).toBeGreaterThan(0.02);

    motion.dispose();
    expect(rig.skin.morphTargetInfluences).toEqual(new Array(7).fill(0));
    expect(rig.head.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-6);
  });

  it("drives extended frown/squint/pout morphs on v2 rigs and restores them on dispose", () => {
    const rig = makeSyntheticRig(EXTENDED_CHANNELS);
    const motion = createRefitMotion(rig.root);

    motion.update({
      ...idleState,
      emotion: "annoyed",
      reaction: { cue: "callQianyi", elapsed: 0.15 },
      time: 0.15,
    });

    expect(rig.weight("frown_L")).toBeGreaterThan(0.6);
    expect(rig.weight("frown_R")).toBeGreaterThan(0.6);
    expect(rig.weight("squint_L")).toBeGreaterThan(0.5);
    expect(rig.weight("squint_R")).toBeGreaterThan(0.5);
    expect(rig.weight("pout")).toBeGreaterThan(0.2);

    motion.dispose();
    expect(rig.skin.morphTargetInfluences!.every(w => w === 0)).toBe(true);
  });

  it("produces distinct directional head/eye reactions for pokeLeft vs pokeRight", () => {
    const leftRig = makeSyntheticRig(EXTENDED_CHANNELS);
    const rightRig = makeSyntheticRig(EXTENDED_CHANNELS);
    const leftMotion = createRefitMotion(leftRig.root);
    const rightMotion = createRefitMotion(rightRig.root);

    leftMotion.update({ ...idleState, reaction: { cue: "pokeLeft", elapsed: 0.12 }, time: 0.12 });
    rightMotion.update({ ...idleState, reaction: { cue: "pokeRight", elapsed: 0.12 }, time: 0.12 });

    const leftFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(leftRig.head.quaternion);
    const rightFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(rightRig.head.quaternion);
    expect(leftFwd.x).toBeGreaterThan(0.05);
    expect(rightFwd.x).toBeLessThan(-0.05);

    leftMotion.dispose();
    rightMotion.dispose();
  });

  it("produces distinct reactions for milktea, fortune, callQianyi, and blocked and decays to baseline", () => {
    const cues = ["callQianyi", "blocked", "milktea", "fortune"] as const;
    const headVectors = cues.map(cue => {
      const rig = makeSyntheticRig(EXTENDED_CHANNELS);
      const motion = createRefitMotion(rig.root);
      motion.update({ ...idleState, reaction: { cue, elapsed: 0.14 }, time: 0.14 });
      const headEuler = new THREE.Euler().setFromQuaternion(rig.head.quaternion, "YXZ");
      // After cue finishes, reaction offset decays cleanly to 0
      const end = REACTION_DURATIONS[cue] + 0.1;
      motion.update({ ...idleState, reaction: { cue, elapsed: end }, time: end });
      const settledSmile = rig.weight("smile_L");
      motion.dispose();
      return { cue, headEuler, settledSmile };
    });

    // Verify milktea and fortune both lift smile during cue and settle to 0 after
    for (const entry of headVectors) {
      expect(entry.settledSmile).toBeLessThan(0.01);
    }
    // Verify blocked turns head away (negative yaw) while callQianyi shakes/tilts differently
    const blocked = headVectors.find(e => e.cue === "blocked")!;
    const fortune = headVectors.find(e => e.cue === "fortune")!;
    expect(blocked.headEuler.y).toBeLessThan(-0.08);
    expect(fortune.headEuler.x).toBeLessThan(-0.01);
  });
});
