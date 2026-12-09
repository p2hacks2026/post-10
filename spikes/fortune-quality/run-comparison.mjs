#!/usr/bin/env node
// Issue #4 比較検証ランナー
// 既定は模擬モード（--mode mock・外部通信0件・課金0円）。
// 実API比較を行う場合のみ、利用枠・予算を確認した上で --mode live を明示指定する。

import { CONSENT_VERSION, FICTIONAL_PROFILES, POSE_PRESETS } from "./fixtures.mjs";
import {
  createMockProvider,
  createOpenAIProvider,
  createGeminiProvider,
  createAnthropicProvider,
  generateFortune,
} from "./fortune-adapter.mjs";

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};

const mode = getArg("--mode", "mock"); // "mock" | "live"
const limit = Math.min(Number(getArg("--limit", mode === "live" ? "3" : "15")), 15);
const providersArg = getArg("--providers", "openai,gemini,anthropic");

const VALID_CONSENT = { accepted: true, version: CONSENT_VERSION };

const cases = [];
for (const profile of FICTIONAL_PROFILES) {
  for (const pose of POSE_PRESETS) {
    cases.push({ profile, pose });
  }
}
const selectedCases = cases.slice(0, limit);

function buildProviders() {
  if (mode === "mock") {
    return [createMockProvider({ mode: "ok", model: "mock-v1", delayMs: 5 })];
  }
  const list = [];
  for (const name of providersArg.split(",").map(s => s.trim()).filter(Boolean)) {
    if (name === "openai") list.push(createOpenAIProvider({ model: getArg("--openai-model", "gpt-4.1-mini") }));
    if (name === "openai-nano") list.push(createOpenAIProvider({ model: "gpt-4.1-nano" }));
    if (name === "gemini") list.push(createGeminiProvider({ model: getArg("--gemini-model", "gemini-2.5-flash-lite") }));
    if (name === "gemini-flash") list.push(createGeminiProvider({ model: "gemini-2.5-flash" }));
    if (name === "anthropic") list.push(createAnthropicProvider({ model: getArg("--anthropic-model", "claude-haiku-4-5") }));
  }
  return list;
}

async function main() {
  const providers = buildProviders();
  console.log(`# Issue #4 比較検証実行結果 (${mode === "mock" ? "模擬実行 / 外部API通信なし" : "実API実行"})`);
  console.log(`- 実行日時: ${new Date().toISOString()}`);
  console.log(`- ケース数: ${selectedCases.length}（架空プロフィール × 仮ポーズ）`);
  console.log("");

  for (const provider of providers) {
    console.log(`## Provider: ${provider.name} / Model: ${provider.model}`);
    console.log("| ケース | 枠 | 結果区分 | 文字数 | レイテンシ(ms) | ポーズID | 生成本文 |");
    console.log("| --- | --- | --- | ---: | ---: | --- | --- |");

    let llmOk = 0;
    let fallbackCount = 0;
    const latencies = [];

    for (let i = 0; i < selectedCases.length; i += 1) {
      const { profile, pose } = selectedCases[i];
      const slotType = i % 2 === 0 ? "initial" : "daily";
      const res = await generateFortune({
        slotType,
        profile,
        pose,
        consent: VALID_CONSENT,
        provider,
        calendarConsent: Boolean(profile.nextDayEventTitle),
      });
      if (res.source === "llm") llmOk += 1;
      if (res.source === "draft_fallback") fallbackCount += 1;
      latencies.push(res.latencyMs);
      const statusLabel = res.source === "llm" ? "llm" : `fallback(${res.failureCode})`;
      console.log(`| ${profile.id}×${pose.poseId} | ${slotType} | ${statusLabel} | ${res.charCount} | ${res.latencyMs} | ${res.poseId} | ${res.fortune} |`);
    }

    latencies.sort((a, b) => a - b);
    const p50 = latencies[Math.floor(latencies.length / 2)] ?? 0;
    const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? 0;
    console.log("");
    console.log(`- サマリー: LLM成功=${llmOk}/${selectedCases.length}, 原案フォールバック=${fallbackCount}, p50=${p50}ms, p95=${p95}ms`);
    console.log("");
  }
}

main().catch(err => {
  console.error("Runner error:", err.message);
  process.exit(1);
});
