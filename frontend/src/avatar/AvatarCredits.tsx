export function AvatarCredits() {
  return (
    <p className="avatar-credits">
      <small>
        使用技術 <a href="https://www.nianticspatial.com/capture/scaniverse-release-notes">Scaniverse</a>
        （撮影・PLY書き出し用の外部アプリ）と <a href="https://github.com/pops-7/gaussian-vrm">Gaussian-VRM</a>
        （端末内でのGVRM変換・表示）。オツゲのポーズは、DVIDS（パブリックドメインと表示された米国政府の映像）とWikimedia Commons（CC0）の動画から、
        MediaPipeで骨格だけを推定して作成しています。詳しいライセンスはREADMEに掲載しています。
        <br />
        <span lang="en">
          The appearance of U.S. Department of War (DoW) visual information does not imply or constitute DoW endorsement.
        </span>
      </small>
    </p>
  )
}
