// Issue #4 検証用 LLM アダプター（FR-002 / FR-013 / contracts/api.md / research.md D-04・D-10 準拠）
// - 初回・通常利用ともに外部LLMを使用（ポーズ選択と LLM as a Judge は不採用）
// - 不同意時は外部送信0件かつ原案表示もしない
// - 障害時（timeout / upstream / invalid_output / configuration）のみ選択済み予言原案を無加工で使用し同じポーズを維持
// - 再閲覧・保存・描画再試行では確定済み結果を再利用し LLM 再実行0件

import { CONSENT_VERSION } from "./fixtures.mjs";

export const LENGTH_POLICY = {
  idealMin: 35,
  idealMax: 65,
  hardMin: 25,
  hardMax: 75,
};

export const DEFAULT_TIMEOUT_MS = {
  initial: 8000,
  daily: 15000,
};

/**
 * 外部LLMへ送信するペイロードを最小化する（FR-002・D-04）。
 * - 既定では「職業」「あなたについて」のみを送信対象とする（生年月日・メールアドレス・認証情報・GVRMパスは除外）。
 * - includeGender=true の場合のみ性別を含める。
 * - calendarConsent=true かつ予定タイトルがある場合のみ翌日予定タイトルを含める（FR-012）。
 */
export function buildMinimalLlmPayload({
  profile,
  pose,
  consent,
  includeGender = false,
  calendarConsent = false,
}) {
  if (!consent || consent.accepted !== true || consent.version !== CONSENT_VERSION) {
    return { ok: false, errorCode: "consent_required", payload: null };
  }
  const occupation = String(profile?.occupation ?? "").trim();
  const about = String(profile?.about ?? "").trim();
  if (!occupation || !about) {
    return { ok: false, errorCode: "invalid_profile", payload: null };
  }

  const minimalProfile = { occupation, about };
  if (includeGender && profile.gender && profile.gender !== "回答しない") {
    minimalProfile.gender = String(profile.gender).trim();
  }

  const payload = {
    profile: minimalProfile,
    poseDescription: pose.poseDescription,
    draftFortune: pose.draftFortune,
  };

  if (calendarConsent && profile.nextDayEventTitle && String(profile.nextDayEventTitle).trim()) {
    payload.nextDayEventTitle = String(profile.nextDayEventTitle).trim();
  }

  return { ok: true, errorCode: null, payload };
}

/**
 * 外部LLMへ渡すシステム・ユーザープロンプトを構築する。
 * JSON 出力（{"fortune":"..."}）に統一し、前置き・装飾の混入を防止する。
 */
export function buildPrompt(payload) {
  const system = [
    "あなたはWebアプリ『オツゲ』の短い予言生成ライターです。",
    "利用者のプロフィール、確定済みの3D分身ポーズの説明、予言原案をもとに、明日起こりそうな少し突拍子もないが妙に説得力のある日本語の予言を1文で新しく作成してください。",
    "ルール:",
    "- 文字数は約50文字（目安40〜60文字、厳守範囲30〜70文字）の日本語1〜2文にする",
    "- ポーズの雰囲気とプロフィールから連想される本人らしさ・意外性・解釈の余地（バーナム効果）を含める",
    "- 予言原案の丸写しは避けつつ、トーンやリズムを活かす",
    "- 個人を特定できる固有名詞や断定的な不吉表現・医療/投資助言は含めない",
    "- 出力は必ず JSON オブジェクトのみ（{\"fortune\":\"...\"}）とし、前置き・解説・Markdown記法は一切出力しない",
  ].join("\n");

  const lines = [
    `職業: ${payload.profile.occupation}`,
    `あなたについて: ${payload.profile.about}`,
  ];
  if (payload.profile.gender) {
    lines.push(`性別: ${payload.profile.gender}`);
  }
  if (payload.nextDayEventTitle) {
    lines.push(`明日の予定タイトル（参考）: ${payload.nextDayEventTitle}`);
  }
  lines.push(`確定済みポーズの説明: ${payload.poseDescription}`);
  lines.push(`予言原案（参考トーン）: ${payload.draftFortune}`);
  lines.push("上記の条件で JSON {\"fortune\":\"...\"} のみを返してください。");

  return { system, user: lines.join("\n") };
}

/**
 * LLM出力の形式・文字数を検査する（D-10 障害判定ルール案）。
 * 正常時は本文文字列を返し、不備時は invalid_output として理由を返す。
 */
export function validateFortuneOutput(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, reason: "empty_response" };
  }
  const trimmed = rawText.trim();
  if (trimmed.includes("```")) {
    return { ok: false, reason: "markdown_fence_detected" };
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  if (!parsed || typeof parsed !== "object" || typeof parsed.fortune !== "string") {
    return { ok: false, reason: "missing_fortune_field" };
  }

  const text = parsed.fortune.trim();
  if (!text) return { ok: false, reason: "empty_fortune" };
  if (/[\r\n]/.test(text)) return { ok: false, reason: "contains_newline" };
  if (/https?:\/\//i.test(text)) return { ok: false, reason: "contains_url" };
  if (/^(はい|承知|以下|予言[:：]|オツゲ[:：])/.test(text)) {
    return { ok: false, reason: "contains_preface" };
  }
  if (!/[ぁ-んァ-ヶ一-龥]/.test(text)) {
    return { ok: false, reason: "not_japanese" };
  }

  const charCount = Array.from(text).length;
  if (charCount < LENGTH_POLICY.hardMin || charCount > LENGTH_POLICY.hardMax) {
    return { ok: false, reason: `length_out_of_range:${charCount}` };
  }

  return {
    ok: true,
    fortune: text,
    charCount,
    inIdealRange: charCount >= LENGTH_POLICY.idealMin && charCount <= LENGTH_POLICY.idealMax,
  };
}

/**
 * 模擬プロバイダー（外部通信なし・決定論的）
 */
export function createMockProvider({ mode = "ok", model = "mock-normal", delayMs = 10 } = {}) {
  let callCount = 0;
  return {
    name: "mock",
    model,
    getCallCount: () => callCount,
    async generate(prompt, { signal }) {
      callCount += 1;
      if (delayMs > 0) {
        await new Promise((resolve, reject) => {
          const t = setTimeout(resolve, delayMs);
          if (signal) {
            signal.addEventListener("abort", () => {
              clearTimeout(t);
              reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
            }, { once: true });
          }
        });
      }

      if (mode === "timeout") {
        const err = new Error("Request timed out");
        err.name = "AbortError";
        throw err;
      }
      if (mode === "upstream_429") {
        const err = new Error("Rate limit exceeded");
        err.code = "upstream";
        err.httpStatus = 429;
        throw err;
      }
      if (mode === "upstream_503") {
        const err = new Error("Service unavailable");
        err.code = "upstream";
        err.httpStatus = 503;
        throw err;
      }
      if (mode === "configuration") {
        const err = new Error("Missing API key");
        err.code = "configuration";
        throw err;
      }
      if (mode === "invalid_json") {
        return { rawText: "明日のあなたは大丈夫です。", usage: { inputTokens: 320, outputTokens: 20 } };
      }
      if (mode === "invalid_preface") {
        return {
          rawText: JSON.stringify({ fortune: "はい、こちらが予言です：明日のあなたは散歩中に少し不思議な看板を見つけて思わず立ち止まるでしょう。" }),
          usage: { inputTokens: 320, outputTokens: 45 },
        };
      }
      if (mode === "invalid_length") {
        return {
          rawText: JSON.stringify({ fortune: "明日は晴れる。" }),
          usage: { inputTokens: 320, outputTokens: 10 },
        };
      }

      // 正常モード：入力プロンプトの職業・ポーズ情報を反映した約50文字の模擬予言を返す
      const occMatch = prompt.user.match(/職業: (.+)/);
      const occ = occMatch ? occMatch[1].trim() : "あなた";
      const poseHint = prompt.user.includes("片脚")
        ? "思いがけない方角を指差した先に"
        : prompt.user.includes("振り返り")
          ? "ふと後ろを振り返った拍子に"
          : "腕を組んで一息ついた瞬間に";
      const text = `明日の${occ}なあなたは、${poseHint}普段なら素通りする小さな発見を面白がるでしょう。`;
      return {
        rawText: JSON.stringify({ fortune: text }),
        usage: { inputTokens: 380, outputTokens: 68 },
      };
    },
  };
}

/**
 * 実APIプロバイダー群（環境変数にキーが設定され、かつ明示的に --mode live を指定した場合のみ使用）
 */
export function createOpenAIProvider({ model = "gpt-4.1-mini", apiKey = process.env.OPENAI_API_KEY } = {}) {
  let callCount = 0;
  return {
    name: "openai",
    model,
    getCallCount: () => callCount,
    async generate(prompt, { signal }) {
      if (!apiKey) {
        const err = new Error("OPENAI_API_KEY is not set");
        err.code = "configuration";
        throw err;
      }
      callCount += 1;
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.9,
          max_tokens: 160,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
        }),
        signal,
      });
      if (!res.ok) {
        const err = new Error(`OpenAI HTTP ${res.status}`);
        err.code = "upstream";
        err.httpStatus = res.status;
        throw err;
      }
      const data = await res.json();
      return {
        rawText: data?.choices?.[0]?.message?.content ?? "",
        usage: {
          inputTokens: data?.usage?.prompt_tokens ?? null,
          outputTokens: data?.usage?.completion_tokens ?? null,
        },
      };
    },
  };
}

export function createGeminiProvider({ model = "gemini-2.5-flash-lite", apiKey = process.env.GEMINI_API_KEY } = {}) {
  let callCount = 0;
  return {
    name: "gemini",
    model,
    getCallCount: () => callCount,
    async generate(prompt, { signal }) {
      if (!apiKey) {
        const err = new Error("GEMINI_API_KEY is not set");
        err.code = "configuration";
        throw err;
      }
      callCount += 1;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: "user", parts: [{ text: prompt.user }] }],
          generationConfig: {
            temperature: 0.9,
            maxOutputTokens: 160,
            responseMimeType: "application/json",
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
        signal,
      });
      if (!res.ok) {
        const err = new Error(`Gemini HTTP ${res.status}`);
        err.code = "upstream";
        err.httpStatus = res.status;
        throw err;
      }
      const data = await res.json();
      return {
        rawText: data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "",
        usage: {
          inputTokens: data?.usageMetadata?.promptTokenCount ?? null,
          outputTokens: data?.usageMetadata?.candidatesTokenCount ?? null,
        },
      };
    },
  };
}

export function createAnthropicProvider({ model = "claude-haiku-4-5", apiKey = process.env.ANTHROPIC_API_KEY } = {}) {
  let callCount = 0;
  return {
    name: "anthropic",
    model,
    getCallCount: () => callCount,
    async generate(prompt, { signal }) {
      if (!apiKey) {
        const err = new Error("ANTHROPIC_API_KEY is not set");
        err.code = "configuration";
        throw err;
      }
      callCount += 1;
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 160,
          temperature: 0.9,
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }],
        }),
        signal,
      });
      if (!res.ok) {
        const err = new Error(`Anthropic HTTP ${res.status}`);
        err.code = "upstream";
        err.httpStatus = res.status;
        throw err;
      }
      const data = await res.json();
      return {
        rawText: data?.content?.[0]?.text ?? "",
        usage: {
          inputTokens: data?.usage?.input_tokens ?? null,
          outputTokens: data?.usage?.output_tokens ?? null,
        },
      };
    },
  };
}

/**
 * オツゲ本文生成のオーケストレーション（FR-013 / D-10）。
 * - ポーズ選択は事前に確定済み（LLMによるポーズ選択なし）
 * - LLM as a Judge は使用せず、決定論的バリデーションのみ
 * - 不同意・入力不備は外部送信せず即拒否（原案も返さない）
 * - 外部LLM障害時のみ選択済みの予言原案を無加工で返し、同じ poseId を維持する
 */
export async function generateFortune({
  slotType = "initial", // "initial" | "daily"
  profile,
  pose,
  consent,
  provider,
  includeGender = false,
  calendarConsent = false,
  timeoutMs = DEFAULT_TIMEOUT_MS[slotType] ?? 8000,
  maxFormatRetries = slotType === "daily" ? 1 : 0,
}) {
  const built = buildMinimalLlmPayload({
    profile,
    pose,
    consent,
    includeGender,
    calendarConsent,
  });

  if (!built.ok) {
    return {
      ok: false,
      source: "blocked",
      errorCode: built.errorCode,
      poseId: null,
      fortune: null,
      attempts: 0,
      latencyMs: 0,
    };
  }

  const prompt = buildPrompt(built.payload);
  const startedAt = performance.now();
  let attempts = 0;
  let lastFailureCode = null;
  let lastFailureDetail = null;

  while (attempts <= maxFormatRetries) {
    attempts += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await provider.generate(prompt, { signal: controller.signal });
      clearTimeout(timer);
      const checked = validateFortuneOutput(response.rawText);
      if (checked.ok) {
        return {
          ok: true,
          source: "llm",
          slotType,
          provider: provider.name,
          model: provider.model,
          poseId: pose.poseId,
          fortune: checked.fortune,
          charCount: checked.charCount,
          inIdealRange: checked.inIdealRange,
          attempts,
          latencyMs: Math.round(performance.now() - startedAt),
          usage: response.usage ?? null,
          failureCode: null,
          failureDetail: null,
        };
      }
      lastFailureCode = "invalid_output";
      lastFailureDetail = checked.reason;
      // 形式不備のみ maxFormatRetries の範囲内で再試行可能
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === "AbortError") {
        lastFailureCode = "timeout";
        lastFailureDetail = `timeout_${timeoutMs}ms`;
      } else if (err?.code === "configuration") {
        lastFailureCode = "configuration";
        lastFailureDetail = err.message;
      } else {
        lastFailureCode = "upstream";
        lastFailureDetail = err?.httpStatus ? `http_${err.httpStatus}` : String(err?.message ?? "upstream_error");
      }
      // research.md の方針に従い、送信有無が曖昧な timeout や初回待機短縮のため即座に原案代替へ切り替える
      break;
    }
  }

  return {
    ok: true,
    source: "draft_fallback",
    slotType,
    provider: provider.name,
    model: provider.model,
    poseId: pose.poseId,
    fortune: pose.draftFortune, // 選択済み原案を無加工のまま使用
    charCount: Array.from(pose.draftFortune).length,
    inIdealRange: true,
    attempts,
    latencyMs: Math.round(performance.now() - startedAt),
    usage: null,
    failureCode: lastFailureCode,
    failureDetail: lastFailureDetail,
  };
}

/**
 * 確定済みオツゲの永続化ストア模擬（SC-007: 再閲覧・保存・描画再試行でのLLM再実行0件・ポーズ再選択0件を確認）
 */
export class FortuneSlotStore {
  constructor() {
    this.slots = new Map();
    this.poseSelectCount = 0;
  }

  async ensureSlot({ slotKey, slotType, profile, selectPose, consent, provider }) {
    if (this.slots.has(slotKey)) {
      return this.slots.get(slotKey);
    }
    this.poseSelectCount += 1;
    const pose = selectPose();
    const result = await generateFortune({ slotType, profile, pose, consent, provider });
    if (result.ok) {
      this.slots.set(slotKey, Object.freeze({ ...result }));
    }
    return result;
  }

  // 再閲覧・PNG保存・画像描画再試行はいずれも確定済みスロットのみを参照し LLM を呼ばない
  reviewSlot(slotKey) {
    return this.slots.get(slotKey) ?? null;
  }
  exportPngInputs(slotKey) {
    const slot = this.slots.get(slotKey);
    return slot ? { poseId: slot.poseId, fortune: slot.fortune } : null;
  }
  retryImageRenderInputs(slotKey) {
    const slot = this.slots.get(slotKey);
    return slot ? { poseId: slot.poseId, fortune: slot.fortune } : null;
  }
}
