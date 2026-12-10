# OTUGE 担当別のAI依頼文

[チーム運用](../../docs/team.md) · [実装の引き継ぎ](implementation-handoff.md) · [API契約](contracts/api.md) · [画面・描画契約](contracts/client-render.md)

共通の依頼文は[チーム運用](../../docs/team.md#claude-code--codex--antigravityへの依頼例)にある。以下はその後に足す担当別の注意点。Issue本文と一緒に貼る。

## 共通

```text
git fetch origin のあと origin/integration/mvp を起点に別ブランチで作業し、PRの宛先は integration/mvp にしてください。
AGENTS.md、担当Issue、関連する spec.md の項目と契約だけを読んでください。全リポジトリの調査は不要です。
実装状況と開発環境の状況は implementation-handoff.md で確認し、実装済み・検証済み・デプロイ済みを分けて報告してください。
マージ、クラウドへの反映、他人のPR・Issueの操作は行わないでください。
```

## FE（`shun-god`・`oliveoiler`・`DAVM26`）

```text
変更は frontend/ の担当ファイルに限ります。共通部品（api/、auth/、components/、styles/base.css、dev/MockApp.tsx）を変える場合はPRに明記し、FE統括（shun-god）の確認を受けてください。
モック（VITE_API_MODE=mock）で確認できる状態にし、npm run typecheck と npm run build の結果をPRに書いてください。
GET /fortunes/latest の body はBEが「M月D日 HH:MM、」を付けた完成文です。FEで日時を付け足さないでください。
ポーズは静止ポーズJSON（otuge-static-pose-v1）を適用し、透過描画して背景と合成する方針です。スマホで生のFBXを読み込まないでください。
APIの具体的なJSON構造は未確定です。contracts/api.md が更新されるまでは、現在のAPIの形とモックで進めてください。
本人のPLY・GVRM・写真と、利用許諾を確認していない素材はコミットしないでください。
```

## BE（`issy-088`）

```text
変更は supabase/ に限ります。frontend/ には触れないでください。
共有環境に適用済みのマイグレーション（implementation-handoff.md の「開発環境の状況」を参照）は変更せず、新しい番号で追加してください。
PRでは BE CI（backend-ci-result）の成功を確認してください。ローカル再現は docs/backend-ci.md に従います。
実OpenAI APIとクラウドのSupabaseは、依頼で明示された場合だけ使ってください。APIキーなどの秘密値はコミット・報告に含めないでください。
```

## デザイン・素材

```text
Figma作業のみならGit操作は不要です。受け渡しは docs/design.md の完了条件に従ってください。
ポーズ素材は、ポーズID・抽出元のFBXとフレーム・背景・説明・約50文字の原案・プレビュー画像・利用条件をそろえてIssueに共有してください。
公開できない素材や本人データをIssueやリポジトリに添付しないでください。
```
