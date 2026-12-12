import * as THREE from "three";

const armJoints = [
  { side: "left", indices: [11, 13, 15], view: 1 },
  { side: "right", indices: [12, 14, 16], view: -1 },
];
const armBones = ["UpperArm", "LowerArm", "Hand"];

export function captureArmRays(points, camera, { width, height }) {
  const raycaster = new THREE.Raycaster();
  return points.map(point => {
    if (!(point.score >= 0.4) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return null;
    }
    raycaster.setFromCamera(
      new THREE.Vector2(2 * point.x / width - 1, 1 - 2 * point.y / height),
      camera,
    );
    return raycaster.ray.clone();
  });
}

function intersectViews(front, oblique, maxGap) {
  if (!front || !oblique) return null;
  const cross = front.direction.dot(oblique.direction);
  const denominator = 1 - cross * cross;
  if (denominator < 0.1) return null;
  const separation = oblique.origin.clone().sub(front.origin);
  const a = front.direction.dot(separation);
  const b = oblique.direction.dot(separation);
  const t = (a - cross * b) / denominator;
  const u = (cross * a - b) / denominator;
  if (t <= 0 || u <= 0) return null;
  const first = front.at(t, new THREE.Vector3());
  const second = oblique.at(u, new THREE.Vector3());
  return first.distanceTo(second) <= maxGap ? first.lerp(second, 0.5) : null;
}

export function fitArmPositions(character, boneOperations, views, onDiagnostic) {
  const { humanoid, scene } = character.currentVrm;
  scene.updateMatrixWorld(true);
  for (const { side, indices, view } of armJoints) {
    const names = armBones.map(name => side + name);
    const bones = names.map(name => humanoid.getRawBoneNode(name));
    if (bones.some(bone => !bone?.parent)) continue;
    const before = bones.map(bone => bone.getWorldPosition(new THREE.Vector3()));
    const reach = before[0].distanceTo(before[1]) + before[1].distanceTo(before[2]);
    const targets = indices.map(index =>
      intersectViews(views[0]?.[index], views[view]?.[index], reach * 0.16),
    );
    const valid = reach > 0 && targets.every((target, index) => {
      if (!target || target.distanceTo(before[index]) > reach * 0.55) return false;
      if (index === 0) return true;
      if (!targets[index - 1]) return false;
      const ratio = target.distanceTo(targets[index - 1]) / before[index].distanceTo(before[index - 1]);
      return ratio >= 0.55 && ratio <= 1.65;
    });
    const label = side === "left" ? "左腕" : "右腕";
    if (!valid) {
      onDiagnostic?.(`${label}の位置合わせ · 2視点の推定が不十分なため角度補正を使用`);
      continue;
    }
    bones.forEach((bone, index) => {
      // Convert after moving each parent, so a shoulder shift is not applied twice.
      const local = bone.parent.worldToLocal(targets[index].clone());
      const offset = local.clone().sub(bone.position);
      const operation = boneOperations.find(op => op.boneName === names[index]);
      const fitPosition = { x: offset.x, y: offset.y, z: offset.z };
      if (operation) operation.fitPosition = fitPosition;
      else boneOperations.push({ boneName: names[index], fitPosition });
      bone.position.copy(local);
      bone.updateWorldMatrix(false, true);
    });
    const errors = before.map((point, index) => (100 * point.distanceTo(targets[index]) / reach).toFixed(1));
    onDiagnostic?.(`${label}の位置合わせ · 肩 ${errors[0]}% / 肘 ${errors[1]}% / 手首 ${errors[2]}% 移動（補正前の腕長比）`);
  }
}
