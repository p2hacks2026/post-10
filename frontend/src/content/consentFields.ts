// Labels for the items listed by GET /llm-consent (contracts/api.md). The API returns stable keys;
// an unknown key is shown as it is so a newly sent item is never hidden from the consent text.
const labels: Record<string, string> = {
  occupation: '職業',
  about: 'あなたについて',
  gender: '性別（「回答しない」を選んだ場合は送信しません）',
  age: '年齢（生年月日から算出した満年齢。生年月日そのものは送信しません）',
  poseDescription: '選ばれたポーズの説明',
  draftBody: '予言の原案',
  targetDateTime: '予言の対象日時'
}

export function consentFieldLabels(keys: readonly string[] | undefined): string {
  return (keys ?? []).map(key => labels[key] ?? key).join('、')
}

/** Never sent to the LLM. */
export const notSentItems = '生年月日（年月日そのもの）、分身3Dモデル（GVRM）、メールアドレス、認証情報'
