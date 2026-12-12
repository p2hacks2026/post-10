import { copyFile, cp, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv[2]) throw new Error('Specify an output directory');
const output = resolve(process.argv[2]);
// A new directory prevents stale files from a previous build being deployed.
await mkdir(output);

const files = [
  'mobile-create.html', 'mobile-viewer.html', 'LICENSE.txt',
  'config/base-vrm.js', 'config/vroid-pose.json',
  'models/sakurada-fumiriya.vrm', 'models/LICENSE.md',
  'motions/ekza/idle.vrma', 'motions/ekza/walk.vrma', 'motions/ekza/LICENSE.md',
  'motions/ekza/run.vrma', 'motions/ekza/jump-start.vrma', 'motions/ekza/dance.vrma',
  ...['OrbitControls', 'TrackballControls', 'gaussian-splats-3d.module', 'tfjs-core',
    'tfjs-converter', 'tfjs-backend-webgl', 'pose-detection'].map(name => `lib/${name}.js`)
];
for (const file of files) {
  const destination = join(output, file);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(join(root, file), destination);
}

for (const directory of [
  'apps/preprocess', 'gvrm-format',
  'lib/models/blazepose/detector', 'lib/models/blazepose/landmark/full',
  'lib/models/blazepose/landmark/lite'
]) {
  await cp(join(root, directory), join(output, directory), { recursive: true });
}
await copyFile(join(output, 'mobile-viewer.html'), join(output, 'index.html'));
