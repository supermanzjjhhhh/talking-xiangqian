import * as THREE from "three";
import type { MotionState } from "./types";

const expressions = {
  idle:      { smile: 0,    left: 0,    right: 0,    pitch: 0,      roll: 0 },
  talk:      { smile: 0.12, left: 0.08, right: 0.08, pitch: 0.008,  roll: -0.009 },
  laugh:     { smile: 0.72, left: 0.19, right: 0.17, pitch: -0.026, roll: 0.025 },
  annoyed:   { smile: 0,    left: 0.02, right: 0.23, pitch: 0.032,  roll: -0.031 },
  surprised: { smile: 0,    left: 0.72, right: 0.72, pitch: -0.033, roll: 0 },
} satisfies Record<MotionState["emotion"], object>;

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

  const pose = { smile: 0, browL: 0, browR: 0, tap: 0, pitch: 0, yaw: 0, roll: 0 };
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
      const tap = smooth("tap", clamp(state.tapImpulse));
      const smile = smooth("smile", mood.smile + (repeat ? 0.08 : 0));
      const browL = smooth("browL", mood.left + tap * 0.12);
      const browR = smooth("browR", mood.right + tap * 0.12);

      // Audio and eyelid envelopes arrive smoothed by the caller.
      weights[keys.jawOpen] = clamp(state.mouthOpen);
      weights[keys.smile_L] = weights[keys.smile_R] = smile;
      weights[keys.blink_L] = weights[keys.blink_R] = blink;
      weights[keys.browUp_L] = browL;
      weights[keys.browUp_R] = browR;
      left?.update(blink, browL);
      right?.update(blink, browR);

      // The corneas are wider than deep. Allow a small retraction on lateral
      // gaze and closure, keeping the rotation centered on each eye bone.
      const inset = 0.00075 * x * x + 0.0007 * blink;
      for (const eye of eyes) eye(-0.095 * y, 0.15 * x, 0, inset);

      const breath = Math.sin(1.54 * t + 0.12 * Math.sin(0.5 * t));
      const sway = Math.sin(0.73 * t);
      const speech = state.isSpeaking ? 0.009 * Math.sin(4.7 * t) : 0;
      const pitch = smooth("pitch", mood.pitch - 0.061 * y + speech);
      const yaw = smooth("yaw", 0.105 * x);
      const roll = smooth("roll", mood.roll + (repeat ? 0.024 : 0));
      const nod = pitch + 0.007 * Math.sin(1.16 * t) - 0.032 * tap;
      const turn = yaw + 0.009 * sway;
      const tilt = roll + 0.006 * Math.sin(0.91 * t) + 0.015 * tap;
      spine(0.003 * breath, 0, 0.002 * sway);
      chest(-0.006 * breath - 0.006 * tap, 0.003 * sway, 0);
      neck(nod * 0.3, turn * 0.35, tilt * 0.3);
      head(nod * 0.7, turn * 0.65, tilt * 0.7);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      channels.forEach((name, i) => { weights[keys[name]] = initial[i]; });
      for (const rotate of [spine, chest, neck, head]) rotate(0, 0, 0);
      for (const eye of eyes) eye(0, 0, 0, 0);
      left?.dispose();
      right?.dispose();
    },
  };
}
