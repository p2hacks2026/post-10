// Local ESM wrapper for UMD jszip (loaded via <script src="/node_modules/jszip/dist/jszip.min.js">)
const JSZip = globalThis.JSZip;
if (!JSZip) {
  throw new Error('JSZip global is not loaded. Ensure /node_modules/jszip/dist/jszip.min.js is included before module scripts.');
}
export default JSZip;
