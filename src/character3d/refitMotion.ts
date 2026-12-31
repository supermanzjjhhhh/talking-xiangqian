import * as THREE from "three";
import type { ReactionCue } from "../avatar/types";
import type { MotionState, ReactionMotion } from "./types";

const expressions = {
  idle:      { smile: 0,    left: 0,    right: 0,    pitch: 0,      roll: 0,      frown: 0,    squint: 0,    pout: 0 },
  talk:      { smile: 0.12, left: 0.08, right: 0.08, pitch: 0.008,  roll: -0.009, frown: 0,    squint: 0.04, pout: 0 },
  laugh:     { smile: 0.72, left: 0.19, right: 0.17, pitch: -0.026, roll: 0.025,  frown: 0,    squint: 0.36, pout: 0 },
  annoyed:   { smile: 0,    left: 0.02, right: 0.23, pitch: 0.032,  roll: -0.031, frown: 0.72, squint: 0.56, pout: 0.32 },
  surprised: { smile: 0,    left: 0.72, right: 0.72, pitch: -0.033, roll: 0,      frown: 0,    squint: 0,    pout: 0 },
} satisfies Record<MotionState["emotion"], object>;

const OPTIONAL_CHANNELS = [
  "frown_L",
  "frown_R",
  "pout",
  "squint_L",
  "squint_R",
  "cheekPuff",
] as const;

type OptionalChannel = (typeof OPTIONAL_CHANNELS)[number];

interface ReactionOffsets {
  headPitch: number;
  headYaw: number;
  headRoll: number;
  chestPitch: number;
  chestYaw: number;
  chestRoll: number;
  eyePitch: number;
  eyeYaw: number;
  smile: number;
  browL: number;
  browR: number;
  frownL: number;
  frownR: number;
  squintL: number;
  squintR: number;
  pout: number;
  cheekPuff: number;
}

const ZERO_OFFSETS: ReactionOffsets = {
  headPitch: 0, headYaw: 0, headRoll: 0,
  chestPitch: 0, chestYaw: 0, chestRoll: 0,
  eyePitch: 0, eyeYaw: 0,
  smile: 0, browL: 0, browR: 0,
  frownL: 0, frownR: 0, squintL: 0, squintR: 0, pout: 0, cheekPuff: 0,
};

export const REACTION_DURATIONS: Record<ReactionCue, number> = {
  callQianyi: 1.35,
  blocked: 1.6,
  milktea: 1.3,
  fortune: 1.4,
  pokeLeft: 0.85,
  pokeRight: 0.85,
};

/** Smooth attack-decay envelope peaking near the start and fading to 0 at duration. */
function envelope(elapsed: number, duration: number, attack = 0.08): number {
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= duration) return 0;
  const rise = attack > 0 ? Math.min(1, elapsed / attack) : 1;
  const u = Math.max(0, (elapsed - attack) / Math.max(duration - attack, 0.001));
  const fall = Math.pow(1 - u, 1.8);
  return rise * fall;
}

function evaluateReaction(reaction: ReactionMotion | null | undefined): ReactionOffsets {
  if (!reaction) return ZERO_OFFSETS;
  const { cue, elapsed } = reaction;
  const duration = REACTION_DURATIONS[cue];
  const env = envelope(elapsed, duration);
  if (env <= 0) return ZERO_OFFSETS;

  switch (cue) {
    case "callQianyi": {
      // Rapid dismissive head shake + upward eye roll + frown/squint
      const shake = Math.sin(elapsed * 18.5) * env;
      return {
        ...ZERO_OFFSETS,
        headPitch: -0.045 * env,
        headYaw: 0.24 * shake,
        headRoll: -0.085 * env + 0.05 * shake,
        chestPitch: -0.028 * env,
        chestYaw: 0.045 * shake,
        eyePitch: -0.14 * env,
        eyeYaw: 0.08 * env - 0.05 * shake,
        frownL: 0.85 * env,
        frownR: 0.85 * env,
        squintL: 0.72 * env,
        squintR: 0.72 * env,
        pout: 0.42 * env,
      };
    }
    case "blocked": {
      // Cold turn-away + sharp glare + heavy frown/pout
      return {
        ...ZERO_OFFSETS,
        headPitch: 0.042 * env,
        headYaw: -0.23 * env,
        headRoll: -0.075 * env,
        chestPitch: 0.018 * env,
        chestYaw: -0.075 * env,
        eyePitch: -0.085 * env,
        eyeYaw: 0.13 * env,
        frownL: 0.95 * env,
        frownR: 0.95 * env,
        squintL: 0.78 * env,
        squintR: 0.78 * env,
        pout: 0.55 * env,
      };
    }
    case "pokeLeft":
    case "pokeRight": {
      // Dodge away from the poked cheek, then glare back with eyes
      const dir = cue === "pokeLeft" ? 1 : -1;
      const dodge = envelope(elapsed, 0.55, 0.05);
      const glare = envelope(Math.max(0, elapsed - 0.12), 0.73, 0.09);
      return {
        ...ZERO_OFFSETS,
        headPitch: -0.04 * dodge,
        headYaw: dir * 0.21 * dodge,
        headRoll: -dir * 0.11 * dodge,
        chestYaw: dir * 0.05 * dodge,
        chestRoll: -dir * 0.03 * dodge,
        eyePitch: -0.04 * glare,
        eyeYaw: -dir * 0.15 * glare,
        frownL: 0.6 * glare,
        frownR: 0.6 * glare,
        squintL: (cue === "pokeRight" ? 0.75 : 0.35) * dodge,
        squintR: (cue === "pokeLeft" ? 0.75 : 0.35) * dodge,
        pout: 0.38 * glare,
        cheekPuff: 0.45 * dodge,
      };
    }
    case "milktea": {
      // Happy double nod + warm eye crinkle & smile boost
      const doubleNod = Math.sin(elapsed * 10.5) * env;
      const sway = Math.sin(elapsed * 5.2) * env;
      return {
        ...ZERO_OFFSETS,
        headPitch: 0.11 * doubleNod - 0.02 * env,
        headYaw: 0.04 * sway,
        headRoll: 0.065 * sway,
        chestPitch: 0.022 * doubleNod,
        eyePitch: -0.02 * env,
        smile: 0.35 * env,
        browL: 0.14 * env,
        browR: 0.14 * env,
        squintL: 0.45 * env,
        squintR: 0.45 * env,
      };
    }
    case "fortune": {
      // Excited upward glance + joyful bouncy head sway
      const bounce = Math.sin(elapsed * 8.5) * env;
      const sway = Math.sin(elapsed * 6.2) * env;
      return {
        ...ZERO_OFFSETS,
        headPitch: -0.07 * env + 0.035 * bounce,
        headYaw: 0.095 * sway,
        headRoll: 0.08 * bounce,
        chestPitch: -0.025 * env,
        chestRoll: 0.025 * bounce,
        eyePitch: -0.105 * env,
        eyeYaw: 0.05 * sway,
        smile: 0.32 * env,
        browL: 0.35 * env,
        browR: 0.35 * env,
        squintL: 0.2 * env,
        squintR: 0.2 * env,
      };
    }
  }
}

function clamp(value: number, min = 0) {
  return Number.isFinite(value) ? THREE.MathUtils.clamp(value, min, 1) : 0;
}

// Find the long lash strip and individual hairs by connectivity. UV seams and
// end caps duplicate vertices, and an exporter can reorder the vertex buffer.
function lashSections(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute("position");
  const index = geometry.index;
  const shared = new Map<string, Set<number>>();
  const parts: Set<number>[] = [];
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].join(",");
    const part = shared.get(key) ?? new Set<number>();
    part.add(i);
    shared.set(key, part);
    parts.push(part);
  }
  function connect(a: number, b: number) {
    let first = parts[a], second = parts[b];
    if (first === second) return;
    if (first.size < second.size) [first, second] = [second, first];
    for (const i of second) {
      first.add(i);
      parts[i] = first;
    }
  }
  const count = index?.count ?? position.count;
  for (let i = 0; i < count; i += 3) {
    const a = index?.getX(i) ?? i;
    connect(a, index?.getX(i + 1) ?? i + 1);
    connect(a, index?.getX(i + 2) ?? i + 2);
  }
  return [...new Set(parts)].sort((a, b) => b.size - a.size);
}

// The refit lashes are rigidly weighted to head. Transfer the lid's relative
// displacements once, in the common bind space, onto a private lash geometry.
function bindLashes(root: THREE.Object3D, skin: THREE.Mesh, side: "L" | "R") {
  const mesh = root.getObjectByName(side === "R" ? "lashes_0" : "lashes_1");
  if (!(mesh instanceof THREE.Mesh) || mesh.morphTargetInfluences) return;
  const source = mesh.geometry;
  const position = source.getAttribute("position");
  const face = skin.geometry.getAttribute("position");
  const keys = skin.morphTargetDictionary!;
  const targets = skin.geometry.morphAttributes.position;
  const blink = targets?.[keys["blink_" + side]];
  const brow = targets?.[keys["browUp_" + side]];
  if (!blink || !brow || !skin.geometry.morphTargetsRelative) return;
  const [strip, ...strands] = lashSections(source);
  if (!strands.length) return;

  const lid: number[] = [];
  for (let i = 0; i < face.count; i++) {
    if (blink.getZ(i) > 0.0003) lid.push(i);
  }
  const radiusSq = 0.0015 ** 2;
  const point = new THREE.Vector3();
  const anchors = strands.map(vertices => {
    // The hairs project along +Z. The deepest point sits at the lid.
    const base = new THREE.Vector3(0, 0, Infinity);
    for (const i of vertices) {
      if (position.getZ(i) < base.z) base.fromBufferAttribute(position, i);
    }
    const close = new THREE.Vector3(), lift = new THREE.Vector3();
    let sum = 0;
    for (const i of lid) {
      const distanceSq = point.fromBufferAttribute(face, i).distanceToSquared(base);
      if (distanceSq >= radiusSq) continue;
      const weight = (1 - distanceSq / radiusSq) ** 3;
      close.addScaledVector(point.fromBufferAttribute(blink, i), weight);
      lift.addScaledVector(point.fromBufferAttribute(brow, i), weight);
      sum += weight;
    }
    if (sum) {
      close.divideScalar(sum);
      lift.divideScalar(sum);
      // Seat the lash line on the narrow gap between the fully closed lids.
      close.y -= side === "L" ? 0.00042 : 0.00028;
    }
    return { base, close, lift, vertices };
  });
  for (const i of strip) {
    point.fromBufferAttribute(position, i);
    const closest = anchors.reduce((a, b) =>
      point.distanceToSquared(a.base) < point.distanceToSquared(b.base) ? a : b,
    );
    closest.vertices.add(i);
  }

  const closed = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  const raised = new THREE.BufferAttribute(new Float32Array(position.count * 3), 3);
  closed.name = "blink_" + side;
  raised.name = "browUp_" + side;
  const curl = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.88);
  const offset = new THREE.Vector3();
  for (const { base, close, lift, vertices } of anchors) {
    for (const i of vertices) {
      point.fromBufferAttribute(position, i).sub(base);
      offset.copy(point).applyQuaternion(curl).sub(point).add(close);
      closed.setXYZ(i, offset.x, offset.y, offset.z);
      raised.setXYZ(i, lift.x, lift.y, lift.z);
    }
  }

  const geometry = source.clone();
  geometry.morphTargetsRelative = true;
  geometry.morphAttributes.position = [closed, raised];
  mesh.geometry = geometry;
  mesh.updateMorphTargets();
  const weights = mesh.morphTargetInfluences!;
  return {
    update(blink: number, brow: number) {
      weights[0] = blink;
      // The brow raises the upper lid more than the lower lid. Follow the
      // midpoint of the two rims as they meet.
      weights[1] = brow * (1 - 0.5 * blink);
    },
    dispose() {
      mesh.geometry = source;
      mesh.morphTargetDictionary = undefined;
      mesh.morphTargetInfluences = undefined;
      geometry.dispose();
    },
  };
}

/** Bind once to the loaded refit scene, before the first animation frame. */
export function createRefitMotion(root: THREE.Object3D) {
  const skin = root.getObjectByName("head_skin");
  if (!(skin instanceof THREE.Mesh) || !skin.morphTargetDictionary || !skin.morphTargetInfluences) {
    throw new Error("Missing refit head_skin morph targets");
  }
  const keys = skin.morphTargetDictionary;
  const weights = skin.morphTargetInfluences;
  const channels = ["blink_L", "blink_R", "browUp_L", "browUp_R", "smile_L", "smile_R", "jawOpen"];
  const initial = channels.map(name => weights[keys[name]]);
  if (initial.some(value => value === undefined)) throw new Error("Incomplete refit face rig");

  const optionalEntries = OPTIONAL_CHANNELS
    .filter((name): name is OptionalChannel => keys[name] !== undefined && weights[keys[name]] !== undefined)
    .map(name => [name, keys[name], weights[keys[name]]] as const);
  const optionalIndex = new Map<OptionalChannel, number>(
    optionalEntries.map(([name, index]) => [name, index]),
  );
  function setOptional(name: OptionalChannel, value: number) {
    const index = optionalIndex.get(name);
    if (index !== undefined) weights[index] = clamp(value);
  }

  const rotation = new THREE.Euler(0, 0, 0, "YXZ");
  function bindBone(name: string) {
    // GLTFLoader removes the dots in eye.L / eye.R.
    const bone = root.getObjectByName(name) ?? root.getObjectByName(name.replace(".", ""));
    if (!(bone instanceof THREE.Bone)) throw new Error("Missing refit bone " + name);
    const rest = bone.quaternion.clone();
    const z = bone.position.z;
    return (pitch: number, yaw: number, roll: number, inset?: number) => {
      // Parent-space delta: the eyes' local +Y points forward, not local +Z.
      bone.quaternion.setFromEuler(rotation.set(pitch, yaw, roll)).multiply(rest);
      if (inset !== undefined) bone.position.z = z - inset;
    };
  }
  const spine = bindBone("spine"), chest = bindBone("chest");
  const neck = bindBone("neck"), head = bindBone("head");
  const eyes = [bindBone("eye.L"), bindBone("eye.R")];
  const left = bindLashes(root, skin, "L"), right = bindLashes(root, skin, "R");

  const pose = {
    smile: 0, browL: 0, browR: 0, tap: 0, pitch: 0, yaw: 0, roll: 0,
    frown: 0, squint: 0, pout: 0,
  };
  const previous = { ...pose };
  let lastTime = Infinity, blend = 1, disposed = false;
  function smooth(channel: keyof typeof pose, target: number) {
    pose[channel] = THREE.MathUtils.lerp(previous[channel], target, blend);
    return pose[channel];
  }

  return {
    update(state: MotionState): void {
      if (disposed) return;
      const t = Number.isFinite(state.time) ? state.time : 0;
      // Re-evaluate edits at the same timestamp from the same previous pose.
      // A seek or a still frame should sample its target without a stale lag.
      if (t !== lastTime) {
        Object.assign(previous, pose);
        const dt = Math.min(clamp(state.dt), 0.1);
        blend = t < lastTime || dt === 0 ? 1 : 1 - Math.exp(-9 * dt);
        lastTime = t;
      }
      const x = clamp(state.lookX, -1), y = clamp(state.lookY, -1);
      const blink = clamp(state.blink);
      const mood = expressions[state.isBlocked ? "annoyed" : state.emotion];
      const repeat = state.isTomRepeating && !state.isBlocked;
      const rx = evaluateReaction(state.reaction);
      const tap = smooth("tap", clamp(state.tapImpulse));
      const smile = clamp(smooth("smile", mood.smile + (repeat ? 0.08 : 0)) + rx.smile);
      const browL = clamp(smooth("browL", mood.left + tap * 0.12) + rx.browL);
      const browR = clamp(smooth("browR", mood.right + tap * 0.12) + rx.browR);
      const baseFrown = smooth("frown", mood.frown + (state.isBlocked ? 0.18 : 0));
      const baseSquint = smooth("squint", mood.squint + (state.isBlocked ? 0.15 : 0));
      const basePout = smooth("pout", mood.pout + (state.isBlocked ? 0.18 : 0));

      // Audio and eyelid envelopes arrive smoothed by the caller.
      weights[keys.jawOpen] = clamp(state.mouthOpen);
      weights[keys.smile_L] = weights[keys.smile_R] = smile;
      weights[keys.blink_L] = weights[keys.blink_R] = blink;
      weights[keys.browUp_L] = browL;
      weights[keys.browUp_R] = browR;
      setOptional("frown_L", baseFrown + rx.frownL);
      setOptional("frown_R", baseFrown + rx.frownR);
      setOptional("squint_L", baseSquint + rx.squintL);
      setOptional("squint_R", baseSquint + rx.squintR);
      setOptional("pout", basePout + rx.pout);
      setOptional("cheekPuff", rx.cheekPuff);
      left?.update(blink, browL);
      right?.update(blink, browR);

      // The corneas are wider than deep. Allow a small retraction on lateral
      // gaze and closure, keeping the rotation centered on each eye bone.
      const inset = 0.00075 * x * x + 0.0007 * blink;
      const eyePitch = THREE.MathUtils.clamp(-0.095 * y + rx.eyePitch, -0.22, 0.14);
      const eyeYaw = THREE.MathUtils.clamp(0.15 * x + rx.eyeYaw, -0.24, 0.24);
      for (const eye of eyes) eye(eyePitch, eyeYaw, 0, inset);

      const breath = Math.sin(1.54 * t + 0.12 * Math.sin(0.5 * t));
      const sway = Math.sin(0.73 * t);
      const speech = state.isSpeaking ? 0.009 * Math.sin(4.7 * t) : 0;
      const blockedYaw = state.isBlocked ? -0.09 : 0;
      const pitch = smooth("pitch", mood.pitch - 0.061 * y + speech);
      const yaw = smooth("yaw", 0.105 * x + blockedYaw);
      const roll = smooth("roll", mood.roll + (repeat ? 0.024 : 0));
      const nod = pitch + 0.007 * Math.sin(1.16 * t) - 0.032 * tap + rx.headPitch;
      const turn = yaw + 0.009 * sway + rx.headYaw;
      const tilt = roll + 0.006 * Math.sin(0.91 * t) + 0.015 * tap + rx.headRoll;
      spine(0.003 * breath + rx.chestPitch * 0.35, rx.chestYaw * 0.35, 0.002 * sway + rx.chestRoll * 0.35);
      chest(-0.006 * breath - 0.006 * tap + rx.chestPitch * 0.65, 0.003 * sway + rx.chestYaw * 0.65, rx.chestRoll * 0.65);
      neck(nod * 0.3, turn * 0.35, tilt * 0.3);
      head(nod * 0.7, turn * 0.65, tilt * 0.7);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      channels.forEach((name, i) => { weights[keys[name]] = initial[i]; });
      for (const [, index, value] of optionalEntries) weights[index] = value;
      for (const rotate of [spine, chest, neck, head]) rotate(0, 0, 0);
      for (const eye of eyes) eye(0, 0, 0, 0);
      left?.dispose();
      right?.dispose();
    },
  };
}
