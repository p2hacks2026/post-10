import type { VRM } from '@pixiv/three-vrm'
import type { Scene, PerspectiveCamera, Vector3, WebGLRenderer } from 'three'

// 静止画描画が利用する vendored loader のインターフェース。
export class GVRM {
  static load(url: string, scene: Scene, camera: PerspectiveCamera, renderer: WebGLRenderer,
    fileName?: string, signal?: AbortSignal): Promise<GVRM>
  static remove(avatar: GVRM, scene: Scene): Promise<void>
  readonly modelScale?: number
  readonly character: { currentVrm: VRM & { hipPos0: Vector3 } }
  readonly gs: {
    viewer: { viewer: {
      sortPromise: Promise<void> | null
      runSplatSort(force: boolean, forceSortAll: boolean): Promise<boolean>
      disposeSortWorker(): void
    } }
  }
  update(): void
}
