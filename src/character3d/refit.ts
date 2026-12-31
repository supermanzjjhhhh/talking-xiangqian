import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import type { TouchZone } from "../types";
import type { Accessory } from "../avatar/types";
import type { CharacterRig } from "./types";
import { createRefitMotion } from "./refitMotion";

function hitZone(name: string): TouchZone {
  if (/^(hat_|hair_)/.test(name)) return "head";
  if (/^(head_skin|ear_|eye_|glasses_|lashes_|mouth_)/.test(name)) return "face";
  if (name.startsWith("bag_")) return "body";
  return name.startsWith("shoe_") ? "feet" : "body";
}

// The glTF uses overlapping, double-sided cards. Keep the atlas's continuous
// alpha and evaluate the broad hair sheen per vertex to limit overdraw cost.
function hairMaterial(source: THREE.MeshStandardMaterial): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    name: source.name, map: source.map, side: THREE.DoubleSide, transparent: true,
    depthWrite: false, forceSinglePass: true, toneMapped: false,
  });
  mat.onBeforeCompile = (shader) => {
    const varying = "varying float sheenAmount;\n";
    shader.vertexShader = varying + shader.vertexShader.replace("#include <project_vertex>", `
      #include <project_vertex>
      vec3 N = normalize(transformedNormal);
      float sheen = pow(abs(dot(N, normalize(vec3(0.5, 0.65, 0.66)))), 9.0);
      float rim = pow(max(0.0, 1.0 - abs(N.z)), 3.0);
      sheenAmount = 0.74 + (0.36 + 2.4 * sheen + 0.67 * rim) * smoothstep(1.27, 1.57, position.y);
    `);
    shader.fragmentShader = varying + shader.fragmentShader.replace("#include <map_fragment>", `
      #include <map_fragment>
      diffuseColor.rgb *= vec3(1.06, 1.02, 1.0) * sheenAmount;
    `);
  };
  return mat;
}

// Reuse the same geometry, texture and skeleton. Depth from the opaque cores
// prevents rear locks showing through the front, while the tips stay soft.
function addHairDepthPass(hair: THREE.SkinnedMesh): void {
  const core = hair.clone(false);
  core.name = "hair_core";
  core.userData = {};
  const source = hair.material as THREE.MeshBasicMaterial;
  const mat = source.clone();
  mat.onBeforeCompile = source.onBeforeCompile;
  mat.transparent = false;
  mat.depthWrite = true;
  mat.alphaTest = 0.96;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = mat.polygonOffsetUnits = 1;
  core.material = mat;
  core.renderOrder = 1;
  hair.renderOrder = 1;
  hair.parent!.add(core);
}

function addContactShadow(root: THREE.Group): void {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, "rgba(32, 8, 2, 0.60)");
  gradient.addColorStop(0.5, "rgba(32, 8, 2, 0.28)");
  gradient.addColorStop(1, "rgba(32, 8, 2, 0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const mat = new THREE.MeshBasicMaterial({
    map: new THREE.CanvasTexture(canvas), transparent: true, depthWrite: false, toneMapped: false,
  });
  const plane = new THREE.PlaneGeometry(0.31, 0.49);
  for (const x of [-0.086, 0.086]) {
    const shadow = new THREE.Mesh(plane, mat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, 0, 0.055);
    root.add(shadow);
  }
}

// Local ambient occlusion on the original surface, in metres in bind space.
// This follows morphs and bone transforms without modifying any facial vertices.
function portraitShading(mat: THREE.Material, jawIndex: number, hat: THREE.IUniform<boolean>): void {
  mat.onBeforeCompile = (shader) => {
    const varying = "varying vec3 rest; varying float gape;\n";
    shader.uniforms.hasHat = hat;
    shader.vertexShader = varying + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      rest = position;
      gape = morphTargetInfluences[${jawIndex}];
    `);
    shader.fragmentShader = varying + "uniform bool hasHat;\n" + shader.fragmentShader.replace("#include <opaque_fragment>", `
      float scalp = smoothstep(1.556, 1.581, rest.y - 0.19 * max(0.0, rest.z - 0.071));
      outgoingLight *= mix(vec3(1.0), vec3(0.085, 0.065, 0.054), scalp);
      if (hasHat) outgoingLight *= 1.0 - 0.42 * smoothstep(1.451, 1.512, rest.y);
      float x = abs(rest.x) * 1000.0;
      float y = (rest.y - 1.4285) * 1000.0 - 0.47 * smoothstep(2.0, 14.0, x);
      float width = 1.0 - smoothstep(13.0, 23.0, x);
      float lining = (1.0 - smoothstep(0.64, 1.44, abs(y + 0.78))) * width * smoothstep(0.076, 0.091, rest.z);
      outgoingLight = mix(outgoingLight, vec3(0.043, 0.008, 0.007), lining * min(1.0, gape * 1.55));
      #include <opaque_fragment>
    `);
  };
}

function blendEar(mat: THREE.Material): void {
  mat.transparent = true;
  mat.side = THREE.FrontSide;
  mat.onBeforeCompile = (shader) => {
    const varying = "varying float joinMask;\n";
    shader.vertexShader = varying + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      float boundary = 0.0655 + 0.003 * smoothstep(1.45, 1.49, position.y);
      joinMask = smoothstep(boundary - 0.001, boundary + 0.006, abs(position.x));
    `);
    shader.fragmentShader = varying + shader.fragmentShader.replace("#include <opaque_fragment>", `
      diffuseColor.a *= joinMask;
      #include <opaque_fragment>
    `);
  };
}

function configureMesh(mesh: THREE.SkinnedMesh, hat: THREE.IUniform<boolean>): void {
  const mat = mesh.material as THREE.MeshStandardMaterial;
  const name = mesh.name;
  mesh.userData.hitZone = hitZone(name);
  mesh.receiveShadow = true;
  mesh.castShadow = /^(hat_|head_skin|body_skin|torso_tshirt|shorts_chino|bag_)/.test(name);
  // All primitives share bind space. Pad for motion without skinning the entire model on the CPU.
  mesh.geometry.computeBoundingSphere();
  mesh.boundingSphere = mesh.geometry.boundingSphere!.clone();
  mesh.boundingSphere.radius += 0.065;

  if (name === "hair_ribbons") {
    mesh.material = hairMaterial(mat);
  } else if (name === "head_skin") {
    portraitShading(mat, mesh.morphTargetDictionary!.jawOpen, hat);
  } else if (name.startsWith("ear_")) {
    blendEar(mat);
  } else if (name.startsWith("glasses_lens")) {
    mat.depthWrite = false;
    mat.forceSinglePass = true;
    mesh.renderOrder = 2;
  } else if (name === "glasses_frame") {
    mat.transparent = false;
    mat.depthWrite = true;
    mat.opacity = 1;
  }
}

// Per-load ownership includes textures not referenced by the final materials,
// e.g. a replaced hair material or an image decoded after a parse failure.
class ModelResources {
  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly skeletons = new Set<THREE.Skeleton>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly images = new Set<ImageBitmap>();
  private texturesReleased = false;
  private disposed = false;

  collect(root: THREE.Group): void {
    root.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      this.geometries.add(obj.geometry);
      if (obj instanceof THREE.SkinnedMesh) this.skeletons.add(obj.skeleton);
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        this.materials.add(mat);
      }
    });
  }

  track(texture: THREE.Texture): void {
    if (this.textures.has(texture)) return;
    this.textures.add(texture);
    if (this.texturesReleased) this.releaseTexture(texture);
  }

  releaseTextures(): void {
    if (this.texturesReleased) return;
    this.texturesReleased = true;
    for (const texture of this.textures) this.releaseTexture(texture);
  }

  private releaseTexture(texture: THREE.Texture): void {
    texture.dispose();
    const image = texture.image;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap && !this.images.has(image)) {
      this.images.add(image);
      image.close();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    for (const geometry of this.geometries) geometry.dispose();
    for (const skeleton of this.skeletons) skeleton.dispose();
    for (const mat of this.materials) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) this.track(value);
      mat.dispose();
    }
    this.releaseTextures();
    this.disposed = true;
  }
}

export async function loadRefit(modelUrl: string, signal: AbortSignal): Promise<CharacterRig> {
  // FileLoader coalesces concurrent requests by URL. A fresh fetch isolates a
  // new mount from an aborted download for the same model.
  const response = await fetch(modelUrl, { signal });
  if (!response.ok) throw new Error(`写实版加载失败 (HTTP ${response.status})`);
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  const resources = new ModelResources();
  const manager = new THREE.LoadingManager();
  const abort = () => {
    manager.abort();
    // Image decoding can outlive the request, even after fetch is cancelled.
    resources.releaseTextures();
  };
  const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
  loader.register(parser => ({
    name: "refitTextures",
    async loadTexture(index) {
      signal.throwIfAborted();
      const texture = await parser.loadTexture(index);
      if (texture) resources.track(texture);
      return texture;
    },
  }));
  signal.addEventListener("abort", abort, { once: true });
  try {
    const base = THREE.LoaderUtils.extractUrlBase(response.url || modelUrl);
    const { scene: root, parser } = await loader.parseAsync(data, base);
    resources.collect(root);
    signal.throwIfAborted();
    // GLTFLoader can resolve a scene with missing external textures.
    const expectedTextures = parser.json.textures?.length ?? 0;
    const textures = await parser.getDependencies("texture");
    signal.throwIfAborted();
    if (textures.length !== expectedTextures || textures.some(t => !t?.image)) {
      throw new Error("写实版贴图未加载完整");
    }
    return createRig(root, resources);
  } catch (error) {
    manager.abort();
    resources.dispose();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function createRig(root: THREE.Group, resources: ModelResources): CharacterRig {
  try {
    const groups: Record<Accessory, THREE.Object3D[]> = { hat: [], glasses: [], bag: [] };
    const hat = { value: true };
    root.traverse((obj) => {
      if (obj.name.startsWith("hat_")) groups.hat.push(obj);
      if (obj.name.startsWith("glasses_")) groups.glasses.push(obj);
      if (obj.name.startsWith("bag_")) groups.bag.push(obj);
      if (obj instanceof THREE.SkinnedMesh) configureMesh(obj, hat);
    });
    const availableAccessories = (["hat", "glasses", "bag"] as const).filter(
      key => groups[key].length > 0,
    );
    const hair = root.getObjectByName("hair_ribbons");
    if (!(hair instanceof THREE.SkinnedMesh)) throw new Error("写实版缺少发片");
    addHairDepthPass(hair);
    addContactShadow(root);
    const motion = createRefitMotion(root);
    return {
      root,
      availableAccessories,
      update: motion.update,
      setAccessories(values) {
        hat.value = values.hat;
        for (const obj of groups.hat) obj.visible = values.hat;
        for (const obj of groups.glasses) obj.visible = values.glasses;
        for (const obj of groups.bag) obj.visible = values.bag !== false;
      },
      dispose() {
        motion.dispose();
        resources.collect(root);
        resources.dispose();
      },
    };
  } catch (error) {
    // Also own generated meshes and materials if setup failed part way.
    resources.collect(root);
    throw error;
  }
}
