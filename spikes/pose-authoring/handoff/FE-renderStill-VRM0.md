# FE引き継ぎ: 静止ポーズがVRM 0.0の分身で正しく描画されない（renderStill.ts）

2026-12-12 確認（`integration/mvp` `7a8151c`。`6e6dc93` でも `applyPose` は同じ）。FE本体は変更していない。FE担当がこの資料だけで調査・修正できるように書いている。

> **位置づけ（2026-12-12 更新）:** 現在の `renderStill.ts` は、当時の描画契約（`pose-render.md`）どおりの実装です。契約に VRM 0.0 向けの座標変換が書かれていなかったことが原因で、**BE側の仕様・引き継ぎの不足** として扱います。正式な適用規則は [ポーズの描画データ契約「静止ポーズの適用（座標系とVRMのバージョン）」](../../../specs/002-oracle-web-mvp/contracts/pose-render.md#静止ポーズの適用座標系とvrmのバージョン) に追記しました。この資料はその規則をFEの実装に当てはめた補足です。規則と食い違う場合は契約を正とします。

> **状況（2026-12-12）:** FEの修正は PR #91（shun-god、`664d11c`）。2026-12-12 に integration/mvp へマージ済み（`c9fa472`）。BEで差分を確認し、契約どおり（VRM 0.x だけ四元数の x・z と腰の水平移動の符号を反転、1.0・不明は変換なし）であることを確認した。制作ツールの `applyPoseApp` を同じ処理に合わせ、分身3体×9ポーズで正しい適用と関節の位置が一致（差 0 m）。

## 症状

`frontend/src/avatar/renderStill.ts` でチェキの静止画を描くと、VRM 0.0 の分身でポーズが崩れる。本番の分身は PR #35 の CC0素体（`sakurada-fumiriya.vrm`、**VRM 0.0**）から作るので、**すべての利用者が対象になる**。

| ポーズ | 正しい姿勢 | 現在の描画 |
| --- | --- | --- |
| 開発用 `pose_dev_apose`（seed・fixture） | 両腕を下ろしたA字 | 両腕を上げたY字 |
| FBXから抽出した `pose_mm_plank_6077` | 床に手をついたプランク | 反り返って腕を上に伸ばした姿勢 |

## 原因と該当コード

`renderStill.ts` の `applyPose`（9〜28行目）は、静止ポーズの四元数をそのまま正規化ボーンに入れている。

```ts
humanoid.getNormalizedBoneNode(name as VRMHumanBoneName)?.quaternion.fromArray(rotation).normalize()
```

静止ポーズJSONの座標系は `vrm1-normalized-humanoid`（VRM 1.0 の正規化ボーン。モデルは +Z を向く）。VRM 0.0 のモデルは −Z を向いており、three-vrm の `VRMUtils.rotateVRM0`（`vendor/gaussian-vrm/gvrm-format/vrm.js` 126行目）がシーン全体をY軸まわりに180°回す。このとき、正規化ボーンに入れる回転は Y軸まわり180°の座標変換を受ける必要があり、四元数 `(x, y, z, w)` は **`(-x, y, -z, w)`** になる。

同じ変換は、すでに次の場所で行われている（FEの静止ポーズだけが抜けている）:

- `frontend/src/avatar/vendor/gaussian-vrm/gvrm-format/vrm.js` 370行目（回転: `metaVersion === '0' && i % 2 === 0 ? -v : v` で x・z を反転）、376行目（腰の位置: x・z を反転）
- three-vrm 公式サンプルの Mixamo 読み込み（`loadMixamoAnimation.js`）

## VRMのバージョンごとの適用条件

| `vrm.meta?.metaVersion` | 分身の例 | 回転 `[qx, qy, qz, qw]` | 腰の位置（`inPlace: false` で `xzRatio` を使う場合） |
| --- | --- | --- | --- |
| `'0'`（VRM 0.x） | CC0素体のGVRM（本番）、テストに使った2人分 | `[-qx, qy, -qz, qw]` | x・z のずれの符号を反転 |
| `'1'`（VRM 1.0） | — | そのまま | そのまま |
| 上記以外・`vrm.meta` なし（不明） | — | そのまま（`rotateVRM0` もシーンを回さないため、同じ条件にそろえる） | そのまま |

- 腰の高さ（`hipPos0.y * yRatio`）は今のままでよい。変えない。
- 今ある静止ポーズはすべて `inPlace: true` なので、腰の x・z の反転は現状では効かないが、契約上 `xzRatio` を受け付けるので同時に直す。

## 修正前後のコード例

修正前（現状）:

```ts
function applyPose(avatar: GVRM, pose: StaticPose) {
  const vrm = avatar.character.currentVrm
  const { humanoid, hipPos0 } = vrm
  for (const [name, rotation] of Object.entries(pose.bones)) {
    if (!humanoidBones.has(name)) continue
    humanoid.getNormalizedBoneNode(name as VRMHumanBoneName)?.quaternion.fromArray(rotation).normalize()
  }
  const hips = humanoid.getNormalizedBoneNode('hips')
  if (hips && pose.hipsPosition) {
    const { yRatio, inPlace, xzRatio } = pose.hipsPosition
    hips.position.y = hipPos0.y * yRatio
    if (inPlace || xzRatio) {
      hips.position.x = hipPos0.x + (inPlace ? 0 : (xzRatio?.[0] ?? 0) * hipPos0.y)
      hips.position.z = hipPos0.z + (inPlace ? 0 : (xzRatio?.[1] ?? 0) * hipPos0.y)
    }
  }
  humanoid.update()
  avatar.update()
}
```

修正後（例）:

```ts
/** 静止ポーズ（VRM 1.0 の正規化ボーン基準）を、分身のVRMのバージョンに合わせる。VRM 0.0 は x・z を反転する。 */
export function toAvatarSign(metaVersion: string | undefined) {
  return metaVersion === '0' ? -1 : 1
}

function applyPose(avatar: GVRM, pose: StaticPose) {
  const vrm = avatar.character.currentVrm
  const { humanoid, hipPos0 } = vrm
  const sign = toAvatarSign(vrm.meta?.metaVersion)
  for (const [name, [x, y, z, w]] of Object.entries(pose.bones)) {
    if (!humanoidBones.has(name)) continue
    humanoid.getNormalizedBoneNode(name as VRMHumanBoneName)?.quaternion.set(sign * x, y, sign * z, w).normalize()
  }
  const hips = humanoid.getNormalizedBoneNode('hips')
  if (hips && pose.hipsPosition) {
    const { yRatio, inPlace, xzRatio } = pose.hipsPosition
    hips.position.y = hipPos0.y * yRatio
    if (inPlace || xzRatio) {
      hips.position.x = hipPos0.x + (inPlace ? 0 : sign * (xzRatio?.[0] ?? 0) * hipPos0.y)
      hips.position.z = hipPos0.z + (inPlace ? 0 : sign * (xzRatio?.[1] ?? 0) * hipPos0.y)
    }
  }
  humanoid.update()
  avatar.update()
}
```

- `vrm.meta` の型が合わない場合は `(vrm.meta as { metaVersion?: string } | undefined)?.metaVersion` などで読む（three-vrm 3.x の `VRMMeta` は `metaVersion: '0' | '1'`）。
- APIの契約（`contracts/pose-render.md`）・静止ポーズJSON・DBは変えない。FEの適用処理だけの修正。

## 再現手順

### A. pose-authoring ツールで（推奨。GVRMとFBXがあれば数分）

1. [SETUP.md](../SETUP.md) の手順で `spikes/pose-authoring/` を準備し、CC0素体で作ったGVRM（VRM 0.0）を `local-data/gvrm/` に置く（FBXは不要）。
2. `npm run check -- --manifest examples/delivery-sample/pose-manifest.json`（開発用の `pose_dev_apose`。リポジトリに入っている架空のポーズ）
3. `local-data/work/checks/scn_dev_apose_station_r1/_sheet.png` を自分で開く。「正しい姿勢」はA字、「現在の本番方式」はY字になる。

「現在の本番方式」は `src/pose-core.js` の `applyPoseApp`（`renderStill.ts` の `applyPose` を写したもの）と、`renderStill` と同じ手順（`src/lab.js` の `renderApp`: alpha・premultipliedAlpha・antialias false のレンダラー、`GVRM.load`、`scaleWithAvatar` のカメラ補正、スプラットの並べ替え後に1回描画）で描いている。

### B. アプリのモックで

1. `frontend/` で `npm run dev`（モック）。分身登録でPLYを変換して登録する（CC0素体なのでVRM 0.0）。
2. オツゲ画面を開く（fixture `fortune-latest-static-pose.json` の `pose_dev_apose`）。
3. チェキの分身が両腕を上げている（期待はA字で両腕を下ろした姿勢）。

## 検証方法と一致度の算出方法

- 比較する2枚: 同じGVRM・同じカメラ（672×928）で描いた透過PNG。
  - 参照（正しい姿勢）: `renderStill.ts` と同じ座標・腰の高さの扱いに、上の符号反転だけを加えた描画（`src/pose-core.js` の `applyPoseReference`）。FBXの元のモーションを PR #35 と同じ方式で再生した姿勢と、抽出した静止ポーズの描画が一致することは別途確認済み（一致度1.0）。
  - 対象: 現在の `renderStill` 方式（`applyPoseApp`）。
- 一致度（`src/lab.js` の `imageDiff`）: 不透明とみなす画素（alpha > 24）の集合を A・B として **IoU = |A∩B| / |A∪B|**。あわせて、どちらかが不透明な画素でのRGBの平均差（0〜255）も出す。
- 2026-12-12 の結果（分身2人、どちらもVRM 0.0、modelScale 0.894 と 1.041）:

| 条件 | プランク | A字（開発用） |
| --- | --- | --- |
| 現在の renderStill 方式 | 0.30〜0.38 | 0.55〜0.62 |
| renderStill 方式に符号反転だけを加えた入力（`[-qx, qy, -qz, qw]` を渡す） | **0.9996〜0.9997** | — |

- 合格の目安: 一致度 **0.97以上**（スプラットの並べ替えの差で1.0にはならない）。

## 回帰テストの提案

1. **符号の単体テスト**: `toAvatarSign('0') === -1`、`toAvatarSign('1') === 1`、`toAvatarSign(undefined) === 1`。四元数の変換関数に切り出す場合は `[0, 0, -0.5, 0.866025]` → VRM 0.0 で `[0, 0, 0.5, 0.866025]`。
2. **向きのテスト（WebGL不要）**: three-vrm の VRM 0.0 のモデル（CC0素体）を読み込み、`pose_dev_apose` を `applyPose` で適用したあと、`leftHand`・`rightHand` のワールド座標の y が `leftUpperArm`・`rightUpperArm` より **下** にあることを確かめる（現状は上にある）。
3. **描画の確認**: 修正後、`spikes/pose-authoring/src/pose-core.js` の `applyPoseApp` を修正後の `applyPose` と同じ内容に更新し、`npm run check` で「本番方式との一致度」が全シチュエーション・全分身で0.97以上になることを確かめる。
4. FEには今テストランナーがない（`frontend/package.json`）。1と2を入れる場合は、Vitest などの追加をFE担当で判断する。

## 関連する別の問題（参考）

- 開発用seed（`supabase/seeds/dev/static_pose_dev.sql`）と fixture のカメラ（`position [1.38, 0.88, 3.45]`、`lookAt [0, 0.8, 0]`）は、分身を原点に置き直して描画していた旧検証ツールで決めた値。`renderStill` の座標（分身はシーンの y ≈ −0.85 に置かれる）では、**符号反転を直しても脚が写真の下で切れる**。正式なポーズのカメラは pose-authoring（本番と同じ座標）で決めるので問題ない。開発用の値を直すかはBE（seed）とFE（fixture）で判断する。
- 背景は 2026-12-12 のPO決定で、FE組み込みの抽象背景からオツゲIDで選ぶ方式（PR #72 の ab2e7e0）になった。`backgroundId` は選択に使わない（[契約](../../../specs/002-oracle-web-mvp/contracts/pose-render.md#背景)）。
