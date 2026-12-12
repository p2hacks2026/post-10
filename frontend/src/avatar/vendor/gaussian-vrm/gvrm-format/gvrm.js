// Copyright (c) 2025 naruya
// Licensed under the MIT License. See LICENSE file in the project root for full license information.


import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as GVRMUtils from './utils.js';
import { VRMCharacter } from './vrm.js';
import { GaussianSplatting } from './gs.js';
import { PLYParser } from './ply.js';
import JSZip from 'jszip'


// Shared by the loader, the archive writer, and the mobile export quality check.
export function getSplatVisibilityBones(character, splatOffsetSpace) {
  const { humanoid } = character.currentVrm;
  const { skinnedMesh } = character;
  const bones = skinnedMesh.skeleton.bones;
  const head = humanoid.getRawBoneNode('head');
  const headTipIndex = bones.findIndex(bone => bone.parent === head && bone.name === 'J_Bip_C_HeadTop_End');
  // Keep the visibility thresholds in VRM-root units, even for scaled meshes.
  const rootFromMesh = splatOffsetSpace === 'mesh'
    ? new THREE.Matrix3().setFromMatrix4(
      character.currentVrm.scene.matrixWorld.clone().invert().multiply(skinnedMesh.matrixWorld),
    ).elements
    : null;
  return {
    head: headTipIndex >= 0 ? headTipIndex : bones.indexOf(head),
    feet: ['leftFoot', 'rightFoot'].map(name => bones.indexOf(humanoid.getRawBoneNode(name))).filter(index => index >= 0),
    rootFromMesh
  };
}

function createBindingMesh(source, geometry) {
  const bindingMesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  bindingMesh.userData.gvrmBindingMesh = true;
  bindingMesh.visible = false;
  bindingMesh.position.copy(source.position);
  bindingMesh.quaternion.copy(source.quaternion);
  bindingMesh.scale.copy(source.scale);
  source.parent.add(bindingMesh);
  bindingMesh.bind(source.skeleton, source.bindMatrix);
  return bindingMesh;
}

function findBodyMesh(scene) {
  const body = scene.getObjectByName('Body');
  if (body?.isSkinnedMesh) return body;
  if (!body) {
    const avatarBody = scene.getObjectByName('AvatarBody');
    if (avatarBody?.isSkinnedMesh) {
      const parts = ['AvatarBody', 'AvatarHead', 'outfit_bottom', 'outfit_shoes', 'outfit_top']
        .map(name => scene.getObjectByName(name)).filter(Boolean);
      if (!parts.every(part => part.isSkinnedMesh && part.geometry.index &&
        part.matrixWorld.equals(avatarBody.matrixWorld) && part.bindMatrix.equals(avatarBody.bindMatrix) &&
        part.skeleton.bones.length === avatarBody.skeleton.bones.length &&
        part.skeleton.bones.every((bone, index) => bone === avatarBody.skeleton.bones[index]))) {
        throw new Error('AvatarBody と頭・衣装で骨格または変換が一致しない。');
      }
      const geometries = parts.map(part => {
        const geometry = new THREE.BufferGeometry();
        geometry.setIndex(part.geometry.index);
        for (const name of ['position', 'normal', 'skinIndex', 'skinWeight']) {
          geometry.setAttribute(name, part.geometry.getAttribute(name));
        }
        return geometry;
      });
      const geometry = mergeGeometries(geometries);
      if (!geometry) throw new Error('AvatarBody と頭・衣装の頂点形式が一致しない。');
      return createBindingMesh(avatarBody, geometry);
    }
    const legacyMesh = scene.children[scene.children.length > 4 ? 2 : 1];
    if (legacyMesh?.isSkinnedMesh) return legacyMesh;
    throw new Error('素体 VRM の体メッシュが見つからない。');
  }

  const meshes = [];
  body.traverse(node => { if (node.isSkinnedMesh) meshes.push(node); });
  const [mesh] = meshes;
  if (!mesh) throw new Error('Body にスキニング済みのメッシュが見つからない。');
  if (meshes.length === 1) return mesh;

  // VRoid can split materials into primitives sharing the same vertex table.
  // Join only their triangle indices so GVRM vertex numbers stay stable.
  const attributes = ['position', 'skinIndex', 'skinWeight'];
  if (!meshes.every(part => part.geometry.index && attributes.every(
    name => part.geometry.getAttribute(name) === mesh.geometry.getAttribute(name)
  ))) {
    throw new Error('Body が別々の頂点データを持つ複数のメッシュに分かれている。');
  }
  const indices = new Uint32Array(meshes.reduce((size, part) => size + part.geometry.index.count, 0));
  let offset = 0;
  for (const part of meshes) {
    indices.set(part.geometry.index.array, offset);
    offset += part.geometry.index.count;
  }
  const geometry = new THREE.BufferGeometry();
  for (const name of attributes) geometry.setAttribute(name, mesh.geometry.getAttribute(name));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return createBindingMesh(mesh, geometry);
}

export function validateSplatAssignments(data, count, mesh) {
  const { splatVertexIndices: vertices, splatBoneIndices: bones, splatRelativePoses: poses } = data;
  if (!Number.isSafeInteger(count) || count <= 0 || vertices?.length !== count ||
      bones?.length !== count || poses?.length !== count * 3) {
    throw new Error('生成不良。点の割り当てデータの件数が一致しない。 [ErrorID 7]');
  }
  const vertexCount = mesh.geometry.getAttribute('position').count;
  const boneCount = mesh.skeleton.bones.length;
  for (let i = 0; i < count; i++) {
    const vertex = vertices[i];
    const bone = bones[i];
    const offset = i * 3;
    if (!Number.isInteger(vertex) || vertex < 0 || vertex >= vertexCount ||
        !Number.isInteger(bone) || bone < 0 || bone >= boneCount ||
        !Number.isFinite(poses[offset]) || !Number.isFinite(poses[offset + 1]) ||
        !Number.isFinite(poses[offset + 2])) {
      throw new Error(`生成不良。点 ${i} の頂点・骨番号または相対座標が不正。 [ErrorID 7]`);
    }
  }
}

export function isSplatHiddenOnLoad(relativePoses, boneIndex, index, visibilityBones) {
  const offset = index * 3;
  const x = relativePoses[offset];
  const y = relativePoses[offset + 1];
  const z = relativePoses[offset + 2];
  const m = visibilityBones.rootFromMesh;
  const distance = m ? Math.sqrt(
    (m[0] * x + m[3] * y + m[6] * z) ** 2 +
    (m[1] * x + m[4] * y + m[7] * z) ** 2 +
    (m[2] * x + m[5] * y + m[8] * z) ** 2
  ) : Math.sqrt(x ** 2 + y ** 2 + z ** 2);
  if (visibilityBones.head >= 0 && boneIndex === visibilityBones.head) return distance > 0.3;
  if (visibilityBones.feet.includes(boneIndex)) return distance > 0.1;
  return distance > 0.2;
}

function compactHiddenSplats(plyBuffer, data, visibilityBones) {
  const { splatVertexIndices: vertices, splatBoneIndices: bones, splatRelativePoses: poses } = data;
  const indices = new Uint32Array(bones.length);
  let count = 0;
  for (let i = 0; i < bones.length; i++) {
    if (!isSplatHiddenOnLoad(poses, bones[i], i, visibilityBones)) indices[count++] = i;
  }
  if (count === bones.length) return { plyBuffer, data };
  if (count === 0) throw new Error('生成不良。表示できる点が残っていない。 [ErrorID 7]');

  const parser = new PLYParser();
  const filteredPLY = parser.selectVertexRows(plyBuffer, indices.subarray(0, count), bones.length);
  if (filteredPLY === plyBuffer) return { plyBuffer, data };

  const filteredData = {
    ...data,
    splatVertexIndices: new Array(count),
    splatBoneIndices: new Array(count),
    splatRelativePoses: new Array(count * 3),
  };
  for (let i = 0; i < count; i++) {
    const index = indices[i];
    filteredData.splatVertexIndices[i] = vertices[index];
    filteredData.splatBoneIndices[i] = bones[index];
    filteredData.splatRelativePoses[i * 3] = poses[index * 3];
    filteredData.splatRelativePoses[i * 3 + 1] = poses[index * 3 + 1];
    filteredData.splatRelativePoses[i * 3 + 2] = poses[index * 3 + 2];
  }
  return { plyBuffer: filteredPLY, data: filteredData };
}

export class GVRM extends THREE.Group {
  constructor(character, gs) {
    super();
    this.character = character;
    this.gs = gs;
    this.debugAxes = new Map();
    this.isReady = false;
    this.t = 0;
  }

  static async initVRM(vrmPath, scene, camera, renderer, modelScale, boneOperations, { prepareArmFit = false, vrmPosition, signal } = {}) {
    if ( !boneOperations ) {
      boneOperations = (await (await fetch("./config/vroid-pose.json", { signal })).json()).boneOperations;
    }
    if ( !modelScale ) {
      modelScale = 1.0;
    }
    signal?.throwIfAborted();
    const character = new VRMCharacter(scene, vrmPath, '', modelScale, true, signal);
    await character.loadingPromise;

    try {
      signal?.throwIfAborted();
      const vrmScene = character.currentVrm.scene;
      if (vrmPosition) {
        vrmScene.position.fromArray(vrmPosition);
        vrmScene.position0.copy(vrmScene.position);
      }
      vrmScene.updateMatrixWorld(true);
      const skinnedMesh = character.skinnedMesh = findBodyMesh(vrmScene);
      character.skeletonRoot = vrmScene.getObjectByName('Root')?.children.find(node => node.isBone) ??
        skinnedMesh.skeleton.bones.find(bone => !bone.parent?.isBone);
      if (!character.skeletonRoot) throw new Error('素体 VRM の骨格ルートが見つからない。');

      GVRMUtils.visualizeVRM(character, false);

      GVRMUtils.setPose(character, boneOperations);

      // character.currentVrm.scene.updateMatrixWorld(true);
      skinnedMesh.skeleton.update();
      skinnedMesh.skeleton.computeBoneTexture();
      skinnedMesh.geometry.computeVertexNormals();

      if (vrmScene.getObjectByName('Face') || vrmScene.children[2] === skinnedMesh || skinnedMesh.userData.gvrmBindingMesh) {
        const headNode = character.currentVrm.humanoid.getRawBoneNode('head');
        const headTopEndNode = new THREE.Bone();
        headTopEndNode.name = "J_Bip_C_HeadTop_End";
        headTopEndNode.position.set(0, 0.2, -0.05);
        headTopEndNode.updateMatrixWorld(true);
        headNode.add(headTopEndNode);
        const bones = [...skinnedMesh.skeleton.bones, headTopEndNode];
        const fitted = boneOperations.some(op => op.fitPosition);
        if (fitted || prepareArmFit) {
          // Preserve the VRM inverse binds so the geometry follows the fitted joints.
          // Rebinding at the fitted pose would leave the vertices in their rest pose.
          headTopEndNode.updateWorldMatrix(true, false);
          const inverses = [...skinnedMesh.skeleton.boneInverses, headTopEndNode.matrixWorld.clone().invert()];
          character.armFitBinding = {
            skeleton: new THREE.Skeleton(bones, inverses),
            matrix: skinnedMesh.bindMatrix.clone(),
          };
        }
        if (!fitted) skinnedMesh.bind(new THREE.Skeleton(bones), skinnedMesh.matrixWorld);
      }
      if (boneOperations.some(op => op.fitPosition)) GVRM.applyArmFitBinding(character);
      // call renderer.render after skinnedMesh.bind (?)
      renderer.render(scene, camera);  // ???

      GVRM.captureBindingPose(character);
      return character;
    } catch (error) {
      await character.leave(scene);
      throw error;
    }
  }

  static applyArmFitBinding(character, replaceLegacyBinding = false) {
    const binding = character.armFitBinding;
    if (binding) {
      const { skinnedMesh } = character;
      const previous = skinnedMesh.skeleton;
      skinnedMesh.bind(binding.skeleton, binding.matrix);
      // The old skeleton was created above for this mesh alone.
      if (replaceLegacyBinding) previous.dispose();
      character.armFitBinding = null;
    }
  }

  static captureBindingPose(character) {
    const { skinnedMesh } = character;
    character.currentVrm.scene.updateMatrixWorld(true);
    skinnedMesh.skeleton.update();
    if (!skinnedMesh.skeleton.boneTexture) skinnedMesh.skeleton.computeBoneTexture();
    skinnedMesh.bindMatrix0 = skinnedMesh.bindMatrix.clone();
    skinnedMesh.bindMatrixInverse0 = skinnedMesh.bindMatrixInverse.clone();

    const widthtex = skinnedMesh.skeleton.boneTexture.image.width;
    const heighttex = skinnedMesh.skeleton.boneTexture.image.height;
    const format = skinnedMesh.skeleton.boneTexture.format;
    const type = skinnedMesh.skeleton.boneTexture.type;
    const dataCopy = skinnedMesh.skeleton.boneTexture.image.data.slice();
    skinnedMesh.boneTexture0?.dispose();
    skinnedMesh.boneTexture0 = new THREE.DataTexture(dataCopy, widthtex, heighttex, format, type);
    skinnedMesh.boneTexture0.needsUpdate = true;

  }


  static async initGS(gsPath, gsPosition, gsQuaternion, scene, signal) {
    const gs = new GaussianSplatting(gsPath, 1, gsPosition, gsQuaternion, signal);

    await gs.loadingPromise;  // TODO: refactor
    try {
      signal?.throwIfAborted();
      gs.splatMesh = gs.viewer.splatMesh;
      gs.centers = gs.splatMesh.splatDataTextures.baseData.centers;
      gs.colors = gs.splatMesh.splatDataTextures.baseData.colors;
      gs.covariances = gs.splatMesh.splatDataTextures.baseData.covariances;
      gs.splatCount = gs.splatMesh.geometry.attributes.splatIndex.array.length;

      gs.centers0 = new Float32Array(gs.centers);
      gs.colors0 = new Float32Array(gs.colors);
      gs.covariances0 = new Float32Array(gs.covariances);
      gs.splatMesh.updateDataTexturesFromBaseData(0, gs.splatCount - 1);
    } catch (error) {
      await gs.viewer.dispose().catch(cleanupError => console.warn(cleanupError));
      throw error;
    }

    scene.add(gs);
    return gs;
  }


  static async load(url, scene, camera, renderer, fileName, signal) {
    console.log('Loading GVRM:', url);
    const response = await fetch(url, { signal });
    const zip = await JSZip.loadAsync(response.arrayBuffer());
    signal?.throwIfAborted();
    const vrmFile = zip.file('model.vrm');
    const plyFile = zip.file('model.ply');
    const dataFile = zip.file('data.json');
    if (!vrmFile || !plyFile || !dataFile) {
      throw new Error('Expected model.vrm, model.ply, and data.json at the archive root.');
    }
    const vrmBuffer = await vrmFile.async('arraybuffer');
    signal?.throwIfAborted();
    const plyBuffer = await plyFile.async('arraybuffer');
    signal?.throwIfAborted();
    const extraData = JSON.parse(await dataFile.async('text'));
    signal?.throwIfAborted();

    const vrmBlob = new Blob([vrmBuffer], { type: 'application/octet-stream' });

    const plyBlob = new Blob([plyBuffer], { type: 'application/octet-stream' });

    const modelScale = extraData.modelScale;
    const boneOperations = extraData.boneOperations;

    if (extraData.splatRelativePoses === undefined) {  // TODO: remove
      extraData.splatRelativePoses = extraData.relativePoses;
    }

    const gvrm = new GVRM(null, null);
    try {
      const vrmUrl = URL.createObjectURL(vrmBlob);
      let character;
      try {
        character = gvrm.character = await GVRM.initVRM(vrmUrl, scene, camera, renderer, modelScale, boneOperations, {
          vrmPosition: extraData.vrmPosition,
          signal,
        });
      } finally {
        URL.revokeObjectURL(vrmUrl);
      }

      const count = extraData.splatBoneIndices?.length;
      validateSplatAssignments(extraData, count, character.skinnedMesh);

      // dynamic sort (choose one splat sort)
      const { sceneSplatIndices, boneSceneMap } = GVRM.sortSplatsByBones(extraData);
      // const { sceneSplatIndices, vertexSceneMap } = GVRM.sortSplatsByVertices(extraData);
      const parser = new PLYParser();
      const plyUrl = URL.createObjectURL(plyBlob);
      let sceneUrls;
      try {
        sceneUrls = await parser.splitPLY(plyUrl, sceneSplatIndices, count, signal);
      } finally {
        URL.revokeObjectURL(plyUrl);
      }
      let gs;
      try {
        gs = gvrm.gs = await GVRM.initGS(sceneUrls, extraData.gsPosition, extraData.gsQuaternion, scene, signal);
      } finally {
        for (const sceneUrl of sceneUrls) URL.revokeObjectURL(sceneUrl);
      }

      signal?.throwIfAborted();
      if (gs.splatCount !== count) throw new Error("PLY と点の割り当てデータの件数が一致しない。");
      gvrm.modelScale = modelScale;
      gvrm.boneOperations = boneOperations;
      gvrm.splatOffsetSpace = extraData.splatOffsetSpace;
      // dynamic sort (choose one map)
      gvrm.boneSceneMap = boneSceneMap;
      // gvrm.vertexSceneMap = vertexSceneMap;
      gvrm.fileName = fileName;

      gvrm.updatePMC();
      GVRMUtils.addPMC(scene, gvrm.pmc);
      GVRMUtils.visualizePMC(gvrm.pmc, false);
      renderer.render(scene, camera);

      gvrm.gs.splatVertexIndices = extraData.splatVertexIndices;
      gvrm.gs.splatBoneIndices = extraData.splatBoneIndices;
      gvrm.gs.splatRelativePoses = extraData.splatRelativePoses;
      GVRM.gsCustomizeMaterial(character, gs, renderer.capabilities.maxTextureSize, gvrm.splatOffsetSpace);

      // cleanup splats that are too far from the associated bone
      const visibilityBones = getSplatVisibilityBones(character, gvrm.splatOffsetSpace);
      for (let i = 0; i < gvrm.gs.splatCount; i++) {
        if (isSplatHiddenOnLoad(gvrm.gs.splatRelativePoses, gvrm.gs.splatBoneIndices[i], i, visibilityBones)) {
          gvrm.gs.colors[i * 4 + 3] = 0;
        }
      }

      gvrm.gs.splatMesh.updateDataTexturesFromBaseData(0, gvrm.gs.splatCount - 1);


      function _traverseNodes(node, depth = 0) {
        node.children.forEach(function (childNode) {
          if (childNode.isBone) {
            const types = [
              "J_Bip_L_Hand", "J_Bip_L_LowerArm", "J_Bip_R_Hand", "J_Bip_R_LowerArm",
              "J_Bip_L_LowerLeg", "J_Bip_L_Foot", "J_Bip_R_LowerLeg", "J_Bip_R_Foot",
              "J_Bip_C_Neck", "J_Bip_C_Spine", "J_Bip_C_Chest", "J_Bip_C_UpperChest",
              "J_Bip_C_HeadTop_End",
              "J_Bip_C_Head"];
            if (types.includes(childNode.name)) {
              childNode.updateMatrix();
              childNode.matrixWorld0 = childNode.matrixWorld.clone();
            }
            _traverseNodes(childNode, depth + 1);
          }
        });
      }

      const rootNode = character.skeletonRoot;
      _traverseNodes(rootNode, 1);

      // Store initial world position/quaternion for subscene support
      gvrm.vrmWorldPosition0 = new THREE.Vector3();
      gvrm.vrmWorldQuaternion0 = new THREE.Quaternion();
      character.currentVrm.scene.getWorldPosition(gvrm.vrmWorldPosition0);
      character.currentVrm.scene.getWorldQuaternion(gvrm.vrmWorldQuaternion0);

      gvrm.isReady = true

      return gvrm;
    } catch (error) {
      await GVRM.remove(gvrm, scene).catch(cleanupError => console.warn(cleanupError));
      throw error;
    }
  }

  static async save(gvrm, vrmPath, gsPath, boneOperations, modelScale, fileName, savePly=false, download=true, onStage, onMetadataReady, { compactGvrm = true } = {}) {
    const extraData = {
      modelScale: modelScale,
      boneOperations: boneOperations,
      gsQuaternion: gvrm.gs.viewer.splatMesh.scenes[0].quaternion.toArray(),
      gsPosition: gvrm.gs.viewer.splatMesh.scenes[0].position.toArray(),
      splatVertexIndices: gvrm.gs.splatVertexIndices,
      splatBoneIndices: gvrm.gs.splatBoneIndices,
      splatRelativePoses: gvrm.gs.splatRelativePoses,
    };
    if (boneOperations.some(op => op.fitPosition)) {
      extraData.vrmPosition = gvrm.character.currentVrm.scene.position.toArray();
    }
    if (gvrm.splatOffsetSpace === 'mesh') extraData.splatOffsetSpace = 'mesh';
    const visibilityBones = compactGvrm ? getSplatVisibilityBones(gvrm.character, extraData.splatOffsetSpace) : null;

    if (onMetadataReady) await onMetadataReady(extraData);
    onStage?.('packageInputs');
    const vrmBuffer = await fetch(vrmPath).then(response => response.arrayBuffer());
    const plyBuffer = await fetch(gsPath).then(response => response.arrayBuffer());
    const archive = compactGvrm ? compactHiddenSplats(plyBuffer, extraData, visibilityBones) : { plyBuffer, data: extraData };
    const zip = new JSZip();

    zip.file('model.vrm', vrmBuffer);
    zip.file('model.ply', archive.plyBuffer);
    onStage?.('packageJson');
    zip.file('data.json', JSON.stringify(archive.data));

    onStage?.('packageZip');
    const compression = compactGvrm ? { compression: 'DEFLATE', compressionOptions: { level: 3 } } : { compression: 'STORE' };
    const content = download ? await zip.generateAsync({ ...compression, type: 'blob' }) :
      await new Promise((resolve, reject) => {
        // Freeze small groups as the ZIP arrives. Final assembly uses immutable Blobs.
        const parts = [];
        let chunks = [];
        let bytes = 0;
        function flush() {
          if (bytes) parts.push(new Blob(chunks));
          chunks = [];
          bytes = 0;
        }
        const stream = zip.generateInternalStream({ ...compression, type: 'uint8array', streamFiles: true });
        stream
          .on('data', part => {
            try {
              chunks.push(part);
              bytes += part.byteLength;
              if (bytes >= 1024 * 1024) flush();
            } catch (error) {
              stream.pause();
              reject(error);
            }
          })
          .on('error', reject)
          .on('end', () => {
            try {
              onStage?.('packageBlob');
              flush();
              resolve(new Blob(parts, { type: 'application/zip' }));
            } catch (error) {
              reject(error);
            }
          }).resume();
      });

    if (!fileName && gsPath.endsWith('.ply')) {
      fileName = gsPath.split('/').pop().replace('.ply', '.gvrm');
    } else if (!fileName) {  // blob
      fileName = gsPath.split('/').pop() + '.gvrm';
    }

    onStage?.('packageURL');
    if (gvrm.url) URL.revokeObjectURL(gvrm.url);
    gvrm.url = URL.createObjectURL(content);
    if (download) _downloadURL(gvrm.url, fileName);

    if (savePly) {
      console.log('savePly!');
      const plyBlob = new Blob([plyBuffer], { type: 'application/octet-stream' });
      const plyFileName = fileName.replace('.gvrm', '_processed.ply');
      const url = URL.createObjectURL(plyBlob);
      _downloadURL(url, plyFileName);
      URL.revokeObjectURL(url);
    }

    function _downloadURL(url, name) {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
    }
  }


  static async remove(gvrm, scene) {
    const { character, gs, pmc } = gvrm;
    gvrm.character = null;
    gvrm.gs = null;
    gvrm.pmc = null;
    try {
      if (pmc) GVRMUtils.removePMC(scene, pmc);
    } finally {
      try {
        if (character) await character.leave(scene);
      } finally {
        if (gs) {
          scene.remove(gs);
          await gs.viewer.dispose();
        }
      }
    }
  }

  async load(url, scene, camera, renderer, fileName=null) {
    const _gvrm = await GVRM.load(url, scene, camera, renderer, fileName);

    // TODO: refactor
    this.character = _gvrm.character;
    // this.character.animationUrl = animationUrl;
    // this.character.currentMixer = currentMixer;
    this.gs = _gvrm.gs;
    this.modelScale = _gvrm.modelScale;
    this.boneOperations = _gvrm.boneOperations;
    this.splatOffsetSpace = _gvrm.splatOffsetSpace;
    this.boneSceneMap = _gvrm.boneSceneMap;
    this.vertexSceneMap = _gvrm.vertexSceneMap;
    this.fileName = _gvrm.fileName;
    this.vrmWorldPosition0 = _gvrm.vrmWorldPosition0;
    this.vrmWorldQuaternion0 = _gvrm.vrmWorldQuaternion0;
    this.isReady = true;
  }

  async save(vrmPath, gsPath, boneOperations, modelScale, fileName, savePly=false, download=true, onStage, onMetadataReady, options) {
    await GVRM.save(this, vrmPath, gsPath, boneOperations, modelScale, fileName, savePly, download, onStage, onMetadataReady, options);
  }

  async remove(scene) {
    this.isReady = false;
    await GVRM.remove(this, scene);
  }

  async changeFBX(url, format, options) {
    // GVRMUtils.resetPose(this.character, this.boneOperations);
    await this.character.changeFBX(url, format, options);
  }

  updatePMC() {
    const { pmc } = GVRMUtils.getPointsMeshCapsules(this.character);
    this.pmc = pmc;
  }

  updateByBones() {
    const tempNodePos = new THREE.Vector3();
    const tempChildPos = new THREE.Vector3();
    const tempMidPoint = new THREE.Vector3();
    const tempMat = new THREE.Matrix4();
    const tempQuat = new THREE.Quaternion();
    const gsViewerMatrixWorldInverse = new THREE.Matrix4();
    const gsViewerWorldQuat = new THREE.Quaternion();
    const gsViewerWorldQuatInverse = new THREE.Quaternion();
    const noSortBoneList = [
      "J_Bip_C_Neck", "J_Bip_C_Spine", "J_Bip_C_Chest", "J_Bip_C_UpperChest", "J_Bip_C_HeadTop_End", "J_Bip_C_Head"
    ];

    const skeleton = this.character.skinnedMesh.skeleton;

    // Get GS viewer's world transform for coordinate conversion
    this.gs.viewer.updateMatrixWorld();
    gsViewerMatrixWorldInverse.copy(this.gs.viewer.matrixWorld).invert();
    this.gs.viewer.getWorldQuaternion(gsViewerWorldQuat);
    gsViewerWorldQuatInverse.copy(gsViewerWorldQuat).invert();

    skeleton.bones.forEach((bone) => {
      const children = bone.children;
      if (children.length === 0) return;

      children.forEach(childBone => {
        const childIndex = skeleton.bones.indexOf(childBone);
        const sceneIndex = this.boneSceneMap[childIndex];
        if (sceneIndex === undefined) return;

        bone.updateMatrixWorld(true);
        childBone.updateMatrixWorld(true);
        tempNodePos.setFromMatrixPosition(bone.matrixWorld);
        tempChildPos.setFromMatrixPosition(childBone.matrixWorld);
        tempMidPoint.addVectors(tempNodePos, tempChildPos).multiplyScalar(0.5);

        // Convert world coords directly to GS viewer's local coords
        tempMidPoint.applyMatrix4(gsViewerMatrixWorldInverse);

        // Rotation: bone's rotation change in GS viewer's local coords
        tempMat.extractRotation(childBone.matrixWorld.multiply(childBone.matrixWorld0.clone().invert()));
        tempQuat.setFromRotationMatrix(tempMat);
        tempQuat.premultiply(gsViewerWorldQuatInverse);
        tempQuat.multiply(this.gs.quaternion0);

        const scene = this.gs.viewer.getSplatScene(sceneIndex);
        if (scene) {
          if (!noSortBoneList.includes(childBone.name)) {
            scene.position.copy(tempMidPoint);
            scene.quaternion.copy(tempQuat);
          }
          let axesHelper = this.debugAxes.get(sceneIndex);
          if (!axesHelper) {
            axesHelper = this.createDebugAxes(sceneIndex);
          }
          axesHelper.position.copy(tempMidPoint);
          axesHelper.quaternion.copy(tempQuat);
          // axesHelper.quaternion.copy(tempQuat);
        }
      });
    });
  }

  // deprecated
  // updateByVertices() {}

  createDebugAxes(sceneIndex) {
    const axesHelper = new THREE.AxesHelper(0.3);
    axesHelper.visible = false;
    this.gs.add(axesHelper);
    this.debugAxes.set(sceneIndex, axesHelper);
    return axesHelper;
  }

  update() {
    if (!this.isReady) return;
    // Use local position/quaternion (relative to parent scene)
    let tempQuat = this.character.currentVrm.scene.quaternion.clone();
    let tempQuat0 = this.character.currentVrm.scene.quaternion0.clone();
    let tempPos = this.character.currentVrm.scene.position.clone();
    let tempPos0 = this.character.currentVrm.scene.position0.clone();
    this.gs.viewer.quaternion.copy(tempQuat.multiply(tempQuat0.invert()));
    this.gs.viewer.position.copy(tempPos.sub(tempPos0));
    // this.t += 1.0; GVRMUtils.simpleAnim(this.character, this.t);  // debug
    this.updateByBones();
    this.character.update();
    const { skinnedMesh, skeletonRoot } = this.character;
    if (skinnedMesh.userData.gvrmBindingMesh) {
      // An invisible binding mesh does not receive the renderer's skeleton update.
      skeletonRoot.updateWorldMatrix(true, true);
      skinnedMesh.skeleton.update();
    }
  }

  static sortSplatsByBones(extraData) {
    const sceneSplatIndices = {};

    let sceneCount = 0;
    const boneSceneMap = {};

    for (let i = 0; i < extraData.splatBoneIndices.length; i++) {
      const boneIndex = extraData.splatBoneIndices[i];

      if (boneSceneMap[boneIndex] === undefined) {
        boneSceneMap[boneIndex] = sceneCount;
        sceneCount++;
        sceneSplatIndices[boneSceneMap[boneIndex]] = [];
      }
      sceneSplatIndices[boneSceneMap[boneIndex]].push(i);
    }

    GVRM.updateExtraData(extraData, sceneSplatIndices);

    return { sceneSplatIndices, boneSceneMap };
  }


  // deprecated
  // static sortSplatsByVertices(extraData) {}


  static updateExtraData(extraData, sceneSplatIndices) {

    let splatIndices = [];
    for (let i = 0; i < Object.keys(sceneSplatIndices).length; i++) {
      splatIndices = splatIndices.concat(sceneSplatIndices[i]);
    }

    const splatVertexIndices = [];
    const splatBoneIndices = [];
    const splatRelativePoses = [];

    for (const sceneIndex of Object.keys(sceneSplatIndices)) {
      for (const splatIndex of sceneSplatIndices[sceneIndex]) {
        splatVertexIndices.push(extraData.splatVertexIndices[splatIndex]);
        splatBoneIndices.push(extraData.splatBoneIndices[splatIndex]);
        splatRelativePoses.push(
          extraData.splatRelativePoses[splatIndex * 3],
          extraData.splatRelativePoses[splatIndex * 3 + 1],
          extraData.splatRelativePoses[splatIndex * 3 + 2]
        );
      }
    }

    extraData.splatVertexIndices = splatVertexIndices;
    extraData.splatBoneIndices = splatBoneIndices;
    extraData.splatRelativePoses = splatRelativePoses;
  }


  static gsCustomizeMaterial(character, gs, maxTextureSize = 4096, splatOffsetSpace) {

    gs.splatMesh.material = gs.splatMesh.material.clone();
    gs.splatMesh.material.needsUpdate = true;

    const skinnedMesh = character.skinnedMesh;
    // Archives made before this field was added stored offsets relative to the VRM root.
    const rootWorld = character.currentVrm.scene.matrixWorld;
    const useMeshSpace = splatOffsetSpace === 'mesh';
    const meshMatrixWorld = useMeshSpace ? skinnedMesh.matrixWorld : rootWorld;
    const meshToRootRotation = useMeshSpace
      ? new THREE.Matrix3().setFromMatrix4(
        new THREE.Matrix4().extractRotation(rootWorld.clone().invert().multiply(meshMatrixWorld)),
      )
      : null;

    const meshVertexCount = skinnedMesh.geometry.attributes.position.count;

    const meshPositions = skinnedMesh.geometry.attributes.position.array;
    const meshNormals = skinnedMesh.geometry.attributes.normal.array;
    const meshSkinIndices = skinnedMesh.geometry.attributes.skinIndex.array;
    const meshSkinWeights = skinnedMesh.geometry.attributes.skinWeight.array;
    const gsVertexIndices = gs.splatVertexIndices;
    const gsRelativePoses = gs.splatRelativePoses;

    function textureLayout(count) {
      const width = Math.max(1, Math.min(count, maxTextureSize));
      const height = Math.max(1, Math.ceil(count / width));
      if (height > maxTextureSize) throw new Error('Model exceeds the WebGL texture size limit');
      return { width, height, elements: width * height * 4 };
    }
    const meshLayout = textureLayout(meshVertexCount);
    const splatLayout = textureLayout(gs.splatCount);
    const meshPositionData = new Float32Array(meshLayout.elements);
    const meshNormalData = new Float32Array(meshLayout.elements);
    const meshSkinIndexData = new Float32Array(meshLayout.elements);
    const meshSkinWeightData = new Float32Array(meshLayout.elements);
    const gsMeshVertexIndexData = new Float32Array(splatLayout.elements);
    const gsMeshRelativePosData = new Float32Array(splatLayout.elements);
    GVRMUtils.addChannels(meshPositions, meshPositionData, meshVertexCount, 1);
    GVRMUtils.addChannels(meshNormals, meshNormalData, meshVertexCount, 1);
    meshSkinIndexData.set(meshSkinIndices);
    meshSkinWeightData.set(meshSkinWeights);
    GVRMUtils.addChannels(gsVertexIndices, gsMeshVertexIndexData, gs.splatCount, 3);
    GVRMUtils.addChannels(gsRelativePoses, gsMeshRelativePosData, gs.splatCount, 1);

    const meshPositionTexture = GVRMUtils.createDataTexture(
      meshPositionData, meshLayout.width, meshLayout.height, THREE.RGBAFormat, THREE.FloatType);
    const meshNormalTexture = GVRMUtils.createDataTexture(
      meshNormalData, meshLayout.width, meshLayout.height, THREE.RGBAFormat, THREE.FloatType);
    const meshSkinIndexTexture = GVRMUtils.createDataTexture(
      meshSkinIndexData, meshLayout.width, meshLayout.height, THREE.RGBAFormat, THREE.FloatType);
    const meshSkinWeightTexture = GVRMUtils.createDataTexture(
      meshSkinWeightData, meshLayout.width, meshLayout.height, THREE.RGBAFormat, THREE.FloatType);
    const gsMeshVertexIndexTexture = GVRMUtils.createDataTexture(
      gsMeshVertexIndexData, splatLayout.width, splatLayout.height, THREE.RGBAFormat, THREE.FloatType);
    const gsMeshRelativePosTexture = GVRMUtils.createDataTexture(
      gsMeshRelativePosData, splatLayout.width, splatLayout.height, THREE.RGBAFormat, THREE.FloatType);

    gs.splatMesh.material.addEventListener('dispose', () => {
      for (const texture of [meshPositionTexture, meshNormalTexture, meshSkinIndexTexture,
        meshSkinWeightTexture, gsMeshVertexIndexTexture, gsMeshRelativePosTexture]) texture.dispose();
    });
    gs.splatMesh.material.onBeforeCompile = function (shader) {
      shader.uniforms.meshPositionTexture = { value: meshPositionTexture };
      shader.uniforms.meshNormalTexture = { value: meshNormalTexture };
      shader.uniforms.meshSkinIndexTexture = { value: meshSkinIndexTexture };
      shader.uniforms.meshSkinWeightTexture = { value: meshSkinWeightTexture };
      shader.uniforms.gsMeshVertexIndexTexture = { value: gsMeshVertexIndexTexture };
      shader.uniforms.gsMeshRelativePosTexture = { value: gsMeshRelativePosTexture };
      shader.uniforms.bindMatrix0 = { value: skinnedMesh.bindMatrix0 };
      shader.uniforms.bindMatrix = { value: skinnedMesh.bindMatrix };
      shader.uniforms.bindMatrixInverse0 = { value: skinnedMesh.bindMatrixInverse0 };
      shader.uniforms.bindMatrixInverse = { value: skinnedMesh.bindMatrixInverse };
      shader.uniforms.boneTexture0 = { value: skinnedMesh.boneTexture0 };
      shader.uniforms.boneTexture = { value: skinnedMesh.skeleton.boneTexture };
      shader.uniforms.meshMatrixWorld = { value: meshMatrixWorld };
      if (useMeshSpace) shader.uniforms.meshToRootRotation = { value: meshToRootRotation };
      shader.uniforms.gsMatrix0 = { value: gs.matrix0 };
      shader.uniforms.gsMatrix = { value: gs.viewer.matrixWorld };

      // console.log('Vertex Shader:', shader.vertexShader);
      // console.log('Fragment Shader:', shader.fragmentShader);

      shader.vertexShader = shader.vertexShader.replace(
        '#include <common>',
        `
        #define USE_SKINNING

        #include <common>
        #include <skinning_pars_vertex>  // boneTexture

        uniform sampler2D meshPositionTexture;
        uniform sampler2D meshNormalTexture;
        uniform sampler2D meshSkinIndexTexture;
        uniform sampler2D meshSkinWeightTexture;
        uniform sampler2D gsMeshVertexIndexTexture;
        uniform sampler2D gsMeshRelativePosTexture;
        uniform mat4 meshMatrixWorld;
        ${useMeshSpace ? 'uniform mat3 meshToRootRotation;' : ''}
        uniform mat4 gsMatrix0;
        uniform mat4 gsMatrix;

        uniform mat4 bindMatrix0;
        uniform mat4 bindMatrixInverse0;
        uniform highp sampler2D boneTexture0;

        mat4 getBoneMatrix0( const in float i ) {
          int size = textureSize( boneTexture0, 0 ).x;
          int j = int( i ) * 4;
          int x = j % size;
          int y = j / size;
          vec4 v1 = texelFetch( boneTexture0, ivec2( x, y ), 0 );
          vec4 v2 = texelFetch( boneTexture0, ivec2( x + 1, y ), 0 );
          vec4 v3 = texelFetch( boneTexture0, ivec2( x + 2, y ), 0 );
          vec4 v4 = texelFetch( boneTexture0, ivec2( x + 3, y ), 0 );
          return mat4( v1, v2, v3, v4 );
        }

        // TODO: check this
        vec4 quatFromMat3(mat3 m) {
          float trace = m[0][0] + m[1][1] + m[2][2];
          vec4 q;

          if (trace > 0.0) {
            float s = 0.5 / sqrt(trace + 1.0);
            q.w = 0.25 / s;
            q.x = (m[2][1] - m[1][2]) * s;
            q.y = (m[0][2] - m[2][0]) * s;
            q.z = (m[1][0] - m[0][1]) * s;
          } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
            float s = 2.0 * sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]);
            q.w = (m[2][1] - m[1][2]) / s;
            q.x = 0.25 * s;
            q.y = (m[0][1] + m[1][0]) / s;
            q.z = (m[0][2] + m[2][0]) / s;
          } else if (m[1][1] > m[2][2]) {
            float s = 2.0 * sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]);
            q.w = (m[0][2] - m[2][0]) / s;
            q.x = (m[0][1] + m[1][0]) / s;
            q.y = 0.25 * s;
            q.z = (m[1][2] + m[2][1]) / s;
          } else {
            float s = 2.0 * sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]);
            q.w = (m[1][0] - m[0][1]) / s;
            q.x = (m[0][2] + m[2][0]) / s;
            q.y = (m[1][2] + m[2][1]) / s;
            q.z = 0.25 * s;
          }
          return q;
        }

        vec4 quatInverse(vec4 q) {
          return vec4(-q.x, -q.y, -q.z, q.w) / dot(q, q);
        }

        vec4 quatMultiply(vec4 a, vec4 b) {
          return vec4(
            a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
            a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
            a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
            a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
          );
        }

        mat3 mat3FromQuat(vec4 q) {
          float x = q.x, y = q.y, z = q.z, w = q.w;
          float x2 = x + x, y2 = y + y, z2 = z + z;
          float xx = x * x2, xy = x * y2, xz = x * z2;
          float yy = y * y2, yz = y * z2, zz = z * z2;
          float wx = w * x2, wy = w * y2, wz = w * z2;

          return mat3(
            1.0 - (yy + zz), xy - wz, xz + wy,
            xy + wz, 1.0 - (xx + zz), yz - wx,
            xz - wy, yz + wx, 1.0 - (xx + yy)
          );
        }
        `
      );

      shader.vertexShader = shader.vertexShader.replace(
        'mat4 transform = transforms[sceneIndex]',  // transforms are used for sorting only
        'mat4 transform = gsMatrix * gsMatrix0;'  // order
      );

      shader.vertexShader = shader.vertexShader.replace(
        'vec3 splatCenter = uintBitsToFloat(uvec3(sampledCenterColor.gba));',
        `
        int splatWidth = textureSize(gsMeshVertexIndexTexture, 0).x;
        int splatID = int(splatIndex);
        ivec2 splatTexel = ivec2(splatID % splatWidth, splatID / splatWidth);
        int vertexID = int(texelFetch(gsMeshVertexIndexTexture, splatTexel, 0).r);
        vec3 relativePos = texelFetch(gsMeshRelativePosTexture, splatTexel, 0).rgb;

        int vertexWidth = textureSize(meshPositionTexture, 0).x;
        ivec2 vertexTexel = ivec2(vertexID % vertexWidth, vertexID / vertexWidth);
        vec3 transformed = texelFetch(meshPositionTexture, vertexTexel, 0).rgb;
        vec3 objectNormal = texelFetch(meshNormalTexture, vertexTexel, 0).rgb;
        vec4 skinIndex = texelFetch(meshSkinIndexTexture, vertexTexel, 0);
        vec4 skinWeight = texelFetch(meshSkinWeightTexture, vertexTexel, 0);
        mat4 boneMatX0 = getBoneMatrix0( skinIndex.x );
        mat4 boneMatY0 = getBoneMatrix0( skinIndex.y );
        mat4 boneMatZ0 = getBoneMatrix0( skinIndex.z );
        mat4 boneMatW0 = getBoneMatrix0( skinIndex.w );
        mat4 skinMatrix0 = mat4( 0.0 );
        skinMatrix0 += skinWeight.x * boneMatX0;
        skinMatrix0 += skinWeight.y * boneMatY0;
        skinMatrix0 += skinWeight.z * boneMatZ0;
        skinMatrix0 += skinWeight.w * boneMatW0;
        skinMatrix0 = bindMatrixInverse0 * skinMatrix0 * bindMatrix0;

        #include <skinbase_vertex>  // boneMat
        #include <skinnormal_vertex>  // skinMatrix, using normal
        #include <defaultnormal_vertex>  // ?
        #include <skinning_vertex>

        // vec3 splatCenter = ( vec4(transformed, 1.0) ).xyz;
        // vec3 splatCenter = ( meshMatrixWorld * vec4(transformed, 1.0) ).xyz;
        // vec3 splatCenter = ( meshMatrixWorld * vec4(transformed + relativePos, 1.0) ).xyz;  // GOOD

        vec3 skinnedRelativePos = vec4( skinMatrix * inverse(skinMatrix0) * vec4( relativePos, 0.0 ) ).xyz;
        vec3 splatCenter = ( meshMatrixWorld * vec4(transformed + skinnedRelativePos, 1.0) ).xyz;
        `
      );

      shader.vertexShader = shader.vertexShader.replace(
        // NOTE: transformModelViewMatrix == viewMatrix * transform;  // SplatMaterial.js 143
        'vec4 viewCenter = transformModelViewMatrix * vec4(splatCenter, 1.0);',
        `
        // The splatCenter is the coordinate system for inverse(transform).
        splatCenter = (inverse(transform) * vec4(splatCenter, 1.0)).xyz;
        vec4 viewCenter = transformModelViewMatrix * vec4(splatCenter, 1.0);
        `
      );

      shader.vertexShader = shader.vertexShader.replace(
        'mat3 cov2Dm = transpose(T) * Vrk * T;',
        `
        // for debug
        // Vrk[0][0] *= 25.0; Vrk[1][1] *= 0.1; Vrk[2][2] *= 0.1;
        // Vrk[1][1] *= 25.0; Vrk[0][0] *= 0.1; Vrk[2][2] *= 0.1;
        // Vrk[2][2] *= 25.0; Vrk[0][0] *= 0.1; Vrk[1][1] *= 0.1;

        // via quat
        mat3 gsRotation0 = mat3(gsMatrix0);
        mat3 skinRotationMatrix = mat3(skinMatrix * inverse(skinMatrix0));
        // Splat covariances use the VRM-root axes, while the skin delta uses mesh axes.
        ${useMeshSpace ? 'skinRotationMatrix = meshToRootRotation * skinRotationMatrix * transpose(meshToRootRotation);' : ''}
        mat3 relativeRotation = transpose(gsRotation0) * skinRotationMatrix * gsRotation0;
        vec4 tempQuat = quatFromMat3(relativeRotation);
        tempQuat.y = -tempQuat.y;  // Hardcode, maybe bug in quatFromMat3?
        relativeRotation = mat3FromQuat(tempQuat);
        mat3 rotatedVrk = transpose(relativeRotation) * Vrk * relativeRotation;
        mat3 cov2Dm = transpose(T) * rotatedVrk * T;

        // TODO: via mat
        // mat3 gsRotation0 = mat3(gsMatrix0);
        // mat3 skinRotationMatrix = mat3(skinMatrix * inverse(skinMatrix0));
        // mat3 relativeRotation = transpose(gsRotation0) * skinRotationMatrix * gsRotation0;
        // mat3 rotatedVrk = transpose(relativeRotation) * Vrk * relativeRotation;
        // mat3 cov2Dm = transpose(T) * rotatedVrk * T;
        `
      );
    };
    gs.splatMesh.material.needsUpdate = true;
  }
}


export * as GVRMUtils from './utils.js';
