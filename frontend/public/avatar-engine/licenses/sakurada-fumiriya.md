# 同梱の素体 VRM

`sakurada-fumiriya.vrm` は、pixiv の VRoid プロジェクトが公開している「桜田 史利矢」の調整版です。pixiv の公式ヘルプはこのサンプルモデルを CC0 1.0 と明記しています。 [公式ヘルプ](https://vroid.pixiv.help/hc/en-us/articles/360014788554-Sakurada-Fumiriya) · [VRoid Hub](https://hub.vroid.com/en/characters/6912965120285194650/models/2261505926203110716) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)

このフォークでは、上腕の付け根の間隔を1.40倍、上腕を1.35倍、前腕を1.09倍に調整しました。骨の移動に合わせてメッシュの頂点と逆バインド行列を更新しています。同梱版からはテクスチャとサムネイルを取り除いています。

調整は[移植元のスクリプト](https://github.com/pops-7/gaussian-vrm/tree/ddc9cca22c3922b030c0def90c57c1b2fb4da943/scripts)で再現できます。`original.vrm` は VRoid Hub から入手した元モデルです。

```sh
node scripts/make-arm-fit-vrm.mjs original.vrm arm-fit.vrm 1.35 1.09 1.40
node scripts/strip-vrm-textures.mjs arm-fit.vrm sakurada-fumiriya.vrm
```

| ファイル | SHA-256 |
| --- | --- |
| 元モデル | `a36e91b81518c59f6da0e3f34a176b79090a8c68cc6bd5fe03c1560744b283f3` |
| 腕の調整後 | `88fe232f8ead8c653ade4afcee152e23e1572e3b55229c13c869fc1d4080d684` |
| 同梱するテクスチャなしの調整版 | `b114cd8a090d078c6f5d7ceefbd9993d7d1dbeec6811e408580b95db3fad2b9b` |
