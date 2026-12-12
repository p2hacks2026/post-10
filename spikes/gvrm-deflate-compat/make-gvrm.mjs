// Generate GVRM files with PR #58's real GVRM.save() (download=false → generateInternalStream + streamFiles)
// using a synthetic PLY and the bundled CC0 base model. Usage:
//   node make-gvrm.mjs <baseUrl> <outDir> <name> <splatCount> <compact:1|0> [hiddenRatio]
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
const [base, outDir, name, countArg, compactArg, hiddenArg] = process.argv.slice(2);
const count = Number(countArg); const compact = compactArg === '1'; const hidden = Number(hiddenArg ?? 0.1);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH, // Chromium/Chrome binary; Playwright's bundled one when unset
  args: ['--js-flags=--max-old-space-size=4096'],
});
const page = await browser.newPage();
page.on('console', m => { if (m.type() === 'error') console.error('[page]', m.text()); });
await page.goto(`${base}/avatar-engine/index.html`, { waitUntil: 'load' });
const info = await page.evaluate(async ({ count, compact, hidden, zeroSh }) => {
  const src = await (await fetch('/src/avatar/vendor/gaussian-vrm/gvrm-format/gvrm.js')).text();
  const threeUrl = src.match(/from "(\/node_modules\/\.vite\/deps\/three\.js[^"]*)"/)[1];
  const THREE = await import(threeUrl);
  const { GVRM } = await import('/src/avatar/vendor/gaussian-vrm/gvrm-format/gvrm.js');
  const ops = (await (await fetch('/avatar-engine/vroid-pose.json')).json()).boneOperations;
  const scene = new THREE.Scene();
  const renderer = { render() {} };
  const character = await GVRM.initVRM('/avatar-engine/models/sakurada-fumiriya.vrm', scene, null, renderer, 1.0, ops);
  const boneCount = character.skinnedMesh.skeleton.bones.length;
  const vertexCount = character.skinnedMesh.geometry.getAttribute('position').count;
  // Deterministic PRNG (no personal data).
  let s = 0x2545f491; const rnd = () => ((s ^= s << 13, s ^= s >>> 17, s ^= s << 5) >>> 0) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const props = ['x','y','z','nx','ny','nz','f_dc_0','f_dc_1','f_dc_2', ...Array.from({length:45},(_, i)=>`f_rest_${i}`), 'opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
  const header = ['ply','format binary_little_endian 1.0',`element vertex ${count}`, ...props.map(p => `property float ${p}`),'end_header'].join('\n') + '\n';
  const hb = new TextEncoder().encode(header);
  const ply = new Uint8Array(hb.length + count * props.length * 4);
  ply.set(hb);
  const dv = new DataView(ply.buffer);
  let o = hb.length;
  for (let i = 0; i < count; i++) {
    for (let p = 0; p < props.length; p++) {
      const name = props[p];
      let v;
      if (name.startsWith('n')) v = 0;
      else if (name.startsWith('f_rest')) v = zeroSh ? 0 : gauss() * 0.05;
      else if (name.startsWith('scale')) v = -5 + gauss();
      else v = gauss();
      dv.setFloat32(o, v, true); o += 4;
    }
  }
  const splatVertexIndices = new Array(count), splatBoneIndices = new Array(count), splatRelativePoses = new Array(count * 3);
  for (let i = 0; i < count; i++) {
    splatVertexIndices[i] = Math.floor(rnd() * vertexCount);
    splatBoneIndices[i] = Math.floor(rnd() * boneCount);
    const far = rnd() < hidden ? 2.0 : 0.05;
    for (let k = 0; k < 3; k++) splatRelativePoses[i * 3 + k] = (rnd() - 0.5) * far;
  }
  const plyUrl = URL.createObjectURL(new Blob([ply]));
  const q = new THREE.Quaternion(); const pos = new THREE.Vector3();
  const gvrm = { character, splatOffsetSpace: undefined, gs: { splatVertexIndices, splatBoneIndices, splatRelativePoses, viewer: { splatMesh: { scenes: [{ quaternion: q, position: pos }] } } } };
  const t0 = performance.now();
  await GVRM.save(gvrm, '/avatar-engine/models/sakurada-fumiriya.vrm', plyUrl, ops, 1.0, 'synthetic.gvrm', false, false, undefined, undefined, { compactGvrm: compact });
  const ms = performance.now() - t0;
  const buf = new Uint8Array(await (await fetch(gvrm.url)).arrayBuffer());
  window.__out = buf;
  return { size: buf.length, plySize: ply.length, ms, boneCount, vertexCount };
}, { count, compact, hidden, zeroSh: process.env.ZERO_SH === '1' });
const chunks = [];
const CH = 8 * 1024 * 1024;
for (let off = 0; off < info.size; off += CH) {
  const b64 = await page.evaluate(([off, CH]) => {
    const b = window.__out.subarray(off, off + CH); let s = '';
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
    return btoa(s);
  }, [off, CH]);
  chunks.push(Buffer.from(b64, 'base64'));
}
const out = Buffer.concat(chunks);
writeFileSync(`${outDir}/${name}.gvrm`, out);
console.log(JSON.stringify({ name, compact, count, ...info, written: out.length }));
await browser.close();
