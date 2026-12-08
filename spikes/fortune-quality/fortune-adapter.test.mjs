import test from "node:test";
import assert from "node:assert/strict";
import { CONSENT_VERSION, FICTIONAL_PROFILES, POSE_PRESETS } from "./fixtures.mjs";
import {
  buildMinimalLlmPayload,
  validateFortuneOutput,
  createMockProvider,
  generateFortune,
  FortuneSlotStore,
} from "./fortune-adapter.mjs";

const VALID_CONSENT = { accepted: true, version: CONSENT_VERSION };

test("FR-002 / D-04: 外部LLM送信ペイロードは最小項目のみを含み、個人情報・分身パスを含めない", () => {
  const profile = FICTIONAL_PROFILES[2]; // gender, birthDate, email, gvrmPath, nextDayEventTitle を持つ架空データ
  const pose = POSE_PRESETS[0];

  const built = buildMinimalLlmPayload({
    profile,
    pose,
    consent: VALID_CONSENT,
    includeGender: false,
    calendarConsent: false,
  });

  assert.equal(built.ok, true);
  assert.deepEqual(Object.keys(built.payload.profile).sort(), ["about", "occupation"]);
  assert.equal("nextDayEventTitle" in built.payload, false);
  const serialized = JSON.stringify(built.payload);
  assert.equal(serialized.includes(profile.email), false);
  assert.equal(serialized.includes(profile.gvrmPath), false);
  assert.equal(serialized.includes(profile.birthDate), false);

  // Calendar任意同意が有効な場合のみ翌日予定タイトルを含める（FR-012）
  const withCal = buildMinimalLlmPayload({
    profile,
    pose,
    consent: VALID_CONSENT,
    calendarConsent: true,
  });
  assert.equal(withCal.ok, true);
  assert.equal(withCal.payload.nextDayEventTitle, profile.nextDayEventTitle);
});

test("US-02 / SC-007: 不同意・旧版同意時は外部送信0件かつ原案表示も行わない", async () => {
  const provider = createMockProvider({ mode: "ok" });
  const profile = FICTIONAL_PROFILES[0];
  const pose = POSE_PRESETS[0];

  const denied = await generateFortune({
    slotType: "initial",
    profile,
    pose,
    consent: { accepted: false, version: CONSENT_VERSION },
    provider,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.source, "blocked");
  assert.equal(denied.errorCode, "consent_required");
  assert.equal(denied.fortune, null);
  assert.equal(provider.getCallCount(), 0);

  const stale = await generateFortune({
    slotType: "daily",
    profile,
    pose,
    consent: { accepted: true, version: "2026-12-01-old" },
    provider,
  });
  assert.equal(stale.ok, false);
  assert.equal(provider.getCallCount(), 0);
});

test("FR-013 / SC-007: 初回・通常利用ともLLMで本人向けの約50文字の本文を生成し、任意項目空欄プロフィールでも成立する", async () => {
  const provider = createMockProvider({ mode: "ok", delayMs: 5 });

  for (const slotType of ["initial", "daily"]) {
    const res = await generateFortune({
      slotType,
      profile: FICTIONAL_PROFILES[1], // 性別・生年月日空欄
      pose: POSE_PRESETS[1],
      consent: VALID_CONSENT,
      provider,
    });
    assert.equal(res.ok, true);
    assert.equal(res.source, "llm");
    assert.equal(res.poseId, POSE_PRESETS[1].poseId);
    assert.notEqual(res.fortune, POSE_PRESETS[1].draftFortune);
    assert.equal(res.inIdealRange, true, `charCount=${res.charCount}`);
  }
  assert.equal(provider.getCallCount(), 2);
});

test("FR-013 / D-10 / SC-007: タイムアウト・APIエラー・形式不備・設定不備時は選択済み予言原案へ無加工で切り替わり同じポーズを維持する", async () => {
  const failureModes = [
    ["timeout", "timeout"],
    ["upstream_429", "upstream"],
    ["upstream_503", "upstream"],
    ["invalid_json", "invalid_output"],
    ["invalid_preface", "invalid_output"],
    ["invalid_length", "invalid_output"],
    ["configuration", "configuration"],
  ];

  for (const [mode, expectedCode] of failureModes) {
    const provider = createMockProvider({ mode, delayMs: 2 });
    const pose = POSE_PRESETS[2];
    const res = await generateFortune({
      slotType: "initial",
      profile: FICTIONAL_PROFILES[0],
      pose,
      consent: VALID_CONSENT,
      provider,
      timeoutMs: 50,
    });

    assert.equal(res.ok, true, `mode=${mode}`);
    assert.equal(res.source, "draft_fallback", `mode=${mode}`);
    assert.equal(res.failureCode, expectedCode, `mode=${mode}`);
    assert.equal(res.poseId, pose.poseId, `mode=${mode} must keep same poseId`);
    assert.equal(res.fortune, pose.draftFortune, `mode=${mode} must use unmodified draftFortune`);
  }
});

test("SC-007: 再閲覧・PNG保存・画像描画再試行ではLLM再実行0件・ポーズ再選択0件", async () => {
  const store = new FortuneSlotStore();
  const provider = createMockProvider({ mode: "ok", delayMs: 2 });
  const slotKey = "user-p01:2026-12-09:initial";

  const first = await store.ensureSlot({
    slotKey,
    slotType: "initial",
    profile: FICTIONAL_PROFILES[0],
    selectPose: () => POSE_PRESETS[0],
    consent: VALID_CONSENT,
    provider,
  });
  assert.equal(provider.getCallCount(), 1);
  assert.equal(store.poseSelectCount, 1);

  // 重複確保呼び出し（リロード・再ログイン想定）でも再実行0件
  const reload = await store.ensureSlot({
    slotKey,
    slotType: "initial",
    profile: FICTIONAL_PROFILES[0],
    selectPose: () => POSE_PRESETS[1],
    consent: VALID_CONSENT,
    provider,
  });
  const reviewed = store.reviewSlot(slotKey);
  const pngInputs = store.exportPngInputs(slotKey);
  const retryRenderInputs = store.retryImageRenderInputs(slotKey);

  assert.equal(provider.getCallCount(), 1);
  assert.equal(store.poseSelectCount, 1);
  assert.equal(reload.fortune, first.fortune);
  assert.equal(reviewed.poseId, first.poseId);
  assert.deepEqual(pngInputs, { poseId: first.poseId, fortune: first.fortune });
  assert.deepEqual(retryRenderInputs, { poseId: first.poseId, fortune: first.fortune });
});

test("出力バリデーター: 正常JSONと各種不正形式を正しく判定する", () => {
  const valid = validateFortuneOutput(JSON.stringify({
    fortune: "明日のあなたは、駅の階段で思い出しかけた予定より、その横で見つけた小さな貼り紙に助けられるでしょう。",
  }));
  assert.equal(valid.ok, true);
  assert.equal(valid.inIdealRange, true);

  assert.equal(validateFortuneOutput("```json\n{\"fortune\":\"あ\"}\n```").ok, false);
  assert.equal(validateFortuneOutput("{\"fortune\":\"短すぎ\"}").ok, false);
  assert.equal(validateFortuneOutput("{\"fortune\":\"1行目\\n2行目あああああああああああああああああああああああああ\"}").ok, false);
  assert.equal(validateFortuneOutput("{\"fortune\":\"はい、明日のあなたはきっと良いことがあるでしょう。あああああああああああ\"}").ok, false);
});
