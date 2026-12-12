/// <reference types="vite/client" />

// GVRM(@naruya/gaussian-vrm)には型定義がないので最低限だけ宣言する
declare module '@naruya/gaussian-vrm' {
  import type { Camera, Scene, WebGLRenderer } from 'three';
  export class GVRM {
    static load(url: string, scene: Scene, camera: Camera, renderer: WebGLRenderer, fileName?: string): Promise<any>;
    static remove(gvrm: any, scene: Scene): Promise<void>;
  }
}

// gifenc(GIF の符号化)には型定義がないので、使う分だけ宣言する
declare module 'gifenc' {
  export type Palette = number[][];
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number, options?: { format?: 'rgb565' | 'rgb444' | 'rgba4444'; oneBitAlpha?: boolean | number }): Palette;
  export function applyPalette(rgba: Uint8Array | Uint8ClampedArray, palette: Palette, format?: 'rgb565' | 'rgb444' | 'rgba4444'): Uint8Array;
  export function GIFEncoder(options?: { auto?: boolean; initialCapacity?: number }): {
    writeHeader(): void;
    writeFrame(index: Uint8Array, width: number, height: number, options?: { palette?: Palette; first?: boolean; transparent?: boolean; transparentIndex?: number; delay?: number; repeat?: number; dispose?: number }): void;
    finish(): void;
    reset(): void;
    bytes(): Uint8Array;
  };
}

// 保存ダイアログ(File System Access API。Chrome・Edge)。TypeScript の型にまだ入っていないので宣言する
interface Window {
  showSaveFilePicker?(options?: { suggestedName?: string; types?: { description?: string; accept: Record<string, string[]> }[] }): Promise<FileSystemFileHandle>;
}
