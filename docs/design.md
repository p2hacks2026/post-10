# デザインの受け渡し

[OTUGEのキャンバス](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=16-245)で制作し、担当Issueに対象フレームと確認してほしい点を貼る。閲覧権限はチームで管理する。進捗はIssueで更新し、この表は参照先が変わったときだけ直す。

## 12/8時点の参照候補

以下は制作途中の案を含む。採用・承認の記録は各Issueで確認する。同名フレームはリンク先のIDで区別する。

| 対象 | 参照・確認事項 |
|---|---|
| ロゴ・共通部品 | [デザインシステム](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=0-1)とOTUGEページの書体候補、色、余白を照合。ロゴは共同制作可 |
| サービス紹介 | [hero](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=29-322)の仮文言、素材、登録への入口 |
| 登録・編集 | [登録](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=33-67)・[ログイン](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=33-92)・[編集](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=33-666)。旧入力例が混在。認証と入力項目はレビュー結果に合わせる |
| オツゲ | [カメラ型の候補](https://www.figma.com/design/lnZlEb2mFje6bn87NMGPM0/OTUGE?node-id=33-774)。排出口、チェキ、約50文字の本文、メニューを確認。カメラは装飾 |
| その他 | 分身変換中・失敗時、同意、停止、再試行、保存画像の参照先を確認 |

機能は[仕様書](../specs/002-oracle-web-mvp/spec.md)を参照する。Figmaに残る旧案や仮素材を自動採用しない。外部の操作モックは導線の確認用。

## 完了条件

- 画面は対象フレーム、必要な状態、次の操作、素材の入手先を共有。短い画面や長い本文での扱いも確認する。
- 演出は開始、排出、現像、本文表示の順序と、再閲覧時・演出省略時の静止状態を伝える。絵コンテや短い動画でもよい。
- 素材は用途、形式、出典、利用・再配布可否を記録。公開できない素材や本人データをIssueに添付しない。
- 受け手が実装に着手できたらデザインIssueを閉じる。実装は別Issueでリンクし、仮データと実機での確認を区別する。
- 発表物はスライド、動画、README用画像ごとに担当と使用先を決める。個人情報の映り込みと公開許可を確認する。

進捗確認では、必要な制作物のうち受け渡し済みの件数、実装済みの件数、確認待ちの項目を分ける。試作の枚数を進捗に加算しない。
