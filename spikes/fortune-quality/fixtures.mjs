// Issue #4 技術検証用の架空プロフィール（5名）および仮ポーズ・予言原案セット（3組）
// 実在人物の個人情報および未許諾素材は含めない。

export const CONSENT_VERSION = "2026-12-08-v1";

/**
 * SC-005（架空の5人 × 各3件 = 15件）および FR-002（4項目プロフィール）に沿った架空データ。
 * P-02 は任意項目（性別・生年月日）未入力ケース、P-03 は実装目標の Calendar 任意予定ありケース。
 */
export const FICTIONAL_PROFILES = [
  {
    id: "P-01",
    label: "大学生（情報系）",
    gender: "男性",
    birthDate: "2004-11-08",
    occupation: "大学生（情報系）",
    about: "深夜の散歩と古着屋巡りが好き。よくワイヤレスイヤホンを片方だけなくして部屋を探し回っている。",
    email: "dummy-p01@example.invalid", // 外部LLMには絶対に送信しない確認用フィールド
    gvrmPath: "private/users/p01/avatar.gvrm", // 外部LLMには絶対に送信しない確認用フィールド
    nextDayEventTitle: "",
  },
  {
    id: "P-02",
    label: "Webデザイナー（任意項目空欄）",
    gender: "",
    birthDate: "",
    occupation: "Webデザイナー",
    about: "カフェラテと観葉植物を育てている。締切の前夜になると急に机の配置を変えたくなる癖がある。",
    email: "dummy-p02@example.invalid",
    gvrmPath: "private/users/p02/avatar.gvrm",
    nextDayEventTitle: "",
  },
  {
    id: "P-03",
    label: "営業職（任意予定あり）",
    gender: "女性",
    birthDate: "1997-04-21",
    occupation: "法人営業",
    about: "週末は草野球観戦とサウナ。出張先で駅弁を選ぶのに毎回15分くらい悩んでしまう。",
    email: "dummy-p03@example.invalid",
    gvrmPath: "private/users/p03/avatar.gvrm",
    nextDayEventTitle: "新大阪へ日帰り出張",
  },
  {
    id: "P-04",
    label: "図書館司書",
    gender: "その他",
    birthDate: "1992-09-15",
    occupation: "図書館司書",
    about: "古地図を眺めることと硬めのプリンが好き。雨の日はいつもより少し遠回りして商店街を通って帰る。",
    email: "dummy-p04@example.invalid",
    gvrmPath: "private/users/p04/avatar.gvrm",
    nextDayEventTitle: "",
  },
  {
    id: "P-05",
    label: "大学院生（ロボティクス）",
    gender: "回答しない",
    birthDate: "2001-02-03",
    occupation: "大学院生（ロボティクス専攻）",
    about: "はんだ付けと重量級ボードゲームが趣味。実験が長引いた夜はコンビニの肉まんを買いがち。",
    email: "dummy-p05@example.invalid",
    gvrmPath: "private/users/p05/avatar.gvrm",
    nextDayEventTitle: "",
  },
];

/**
 * #6 の受け渡し条件（ポーズID・FBX/フレーム・説明・予言原案・プレビュー・利用条件）に沿った先行検証用の仮素材。
 * 本実装では #6 で確定・許諾確認済みの素材へ差し替える。
 */
export const POSE_PRESETS = [
  {
    poseId: "pose-01-flamingo",
    fbxRef: "placeholder/flamingo.fbx",
    frame: 42,
    poseDescription: "片脚を高く上げてバランスを取りながら、両腕を斜め上に広げて遠くの何かを自信満々に指差している姿",
    draftFortune: "明日のあなたは、近道を選んだはずなのに、遠回りで見つけた小さな理由をしばらく大事にするでしょう。",
    previewImageRef: "placeholder/pose-01.png",
    licenseNote: "Issue #4 先行検証用の仮データ（本実装では #6 許諾済み素材に置換）",
  },
  {
    poseId: "pose-02-dramatic-lookback",
    fbxRef: "placeholder/lookback.fbx",
    frame: 18,
    poseDescription: "背中を向けたまま首だけ大きく振り返り、なぜか得意げに腰へ手を当ててこちらを見つめている姿",
    draftFortune: "明日のあなたは、忘れ物を取りに戻ったつもりで、ずっと探していた言葉をひとつ思い出すでしょう。",
    previewImageRef: "placeholder/pose-02.png",
    licenseNote: "Issue #4 先行検証用の仮データ（本実装では #6 許諾済み素材に置換）",
  },
  {
    poseId: "pose-03-zen-squat",
    fbxRef: "placeholder/zen-squat.fbx",
    frame: 75,
    poseDescription: "深く腰を落として両腕を胸の前で組み、重要な会議の議長のように真顔で斜め上を見上げている姿",
    draftFortune: "明日のあなたは、予定の合間に選んだ少しだけ不思議な飲み物が、その日の流れをやわらかく変えるでしょう。",
    previewImageRef: "placeholder/pose-03.png",
    licenseNote: "Issue #4 先行検証用の仮データ（本実装では #6 許諾済み素材に置換）",
  },
];
