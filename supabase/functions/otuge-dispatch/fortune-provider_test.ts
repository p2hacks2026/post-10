import assert from "node:assert/strict";
import {
  buildFortuneRequestInput,
  FORTUNE_INSTRUCTIONS,
  type FortuneInput,
  generateFortune,
  type LlmErrorCode,
  validateFortuneBody,
} from "./fortune-provider.ts";

const input: FortuneInput = {
  slotKind: "initial",
  consentValid: true,
  profile: {
    occupation: "架空の研究職",
    about: "散歩が好き",
    gender: "その他",
    age: 34,
  },
  poseDescription: "片手を上げて足元を見る",
  draftBody: "  明日の帰り道で小さな発見がありそう。  ",
  targetDate: "2026-12-11",
  targetTime: "13:25",
};
const live = {
  mode: "live",
  model: "gpt-6-luna",
  apiKey: "fixture-key",
} as const;
const noNetwork: typeof fetch = () => {
  assert.fail("Unexpected network request");
};
const reply = (fortune: unknown) =>
  Response.json({
    status: "completed",
    output: [
      { type: "reasoning" },
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify(fortune) }],
      },
    ],
  });

Deno.test("mock is deterministic, time-aware, style-valid and does not contact OpenAI", async () => {
  const options = { ...live, mode: "mock" as const, fetcher: noNetwork };
  const bodies = new Set<string>();
  for (
    const targetTime of [
      "00:00",
      "02:30",
      "07:05",
      "10:20",
      "13:25",
      "18:10",
      "23:55",
    ]
  ) {
    const timed = { ...input, targetTime };
    const result = await generateFortune(timed, options);
    assert.ok(result);
    assert.equal(result.bodySource, "llm");
    assert.equal(validateFortuneBody(result.body), result.body, result.body);
    assert.doesNotMatch(result.body, /^\d{1,2}月|^\d{1,2}:/);
    assert.deepEqual(result, await generateFortune(timed, options));
    bodies.add(result.body);
  }
  assert.ok(bodies.size >= 4, "mock varies with the target time");
});

Deno.test("200 Responses API sends only consented fields with the target moment and returns the body", async () => {
  const fortune = "普段通話することは少ない人と、ぎこちなく通話する。";
  const fetcher: typeof fetch = (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init?.method, "POST");
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer fixture-key",
    );
    const request = JSON.parse(String(init?.body));
    assert.equal(request.model, live.model);
    assert.equal(request.store, false);
    assert.deepEqual(request.reasoning, { effort: "none" });
    assert.equal(request.text.format.type, "json_schema");
    assert.equal(request.text.format.strict, true);
    assert.equal(request.instructions, FORTUNE_INSTRUCTIONS);
    assert.deepEqual(Object.keys(request.text.format.schema.properties), [
      "fortune",
    ]);
    assert.equal(request.text.format.schema.properties.fortune.type, "string");
    assert.equal(request.text.format.schema.additionalProperties, false);
    // Exact keys, in order: nothing beyond the consented items and the app context.
    assert.deepEqual(Object.keys(JSON.parse(request.input)), [
      "targetDate",
      "targetTime",
      "occupation",
      "about",
      "gender",
      "age",
      "poseDescription",
      "draftBody",
    ]);
    assert.deepEqual(JSON.parse(request.input), {
      targetDate: "2026-12-11",
      targetTime: "13:25",
      occupation: input.profile.occupation,
      about: input.profile.about,
      gender: "その他",
      age: 34,
      poseDescription: input.poseDescription,
      draftBody: input.draftBody,
    });
    // The whole HTTP body: no birth date, email or avatar reference anywhere.
    const raw = String(init?.body);
    for (const secret of ["1992-04-01", "birth", "fixture@example.test", "email", "fixture.gvrm", "gvrm"]) {
      assert.ok(!raw.toLowerCase().includes(secret), `request must not contain ${secret}`);
    }
    return Promise.resolve(reply({ fortune }));
  };
  const extraFields = {
    ...input,
    profile: {
      ...input.profile,
      birthDate: "1992-04-01",
      birth_date: "1992-04-01",
      email: "fixture@example.test",
    },
    avatar: "fixture.gvrm",
    avatarObjectKey: "user/fixture.gvrm",
  };
  assert.deepEqual(await generateFortune(extraFields, { ...live, fetcher }), {
    body: fortune,
    bodySource: "llm",
    llmErrorCode: null,
  });
});

const failureCases: {
  name: string;
  code: LlmErrorCode;
  fetcher: typeof fetch;
  apiKey?: string;
  timeoutMs?: number;
  targetTime?: string;
}[] = [
  {
    name: "401",
    code: "upstream_auth",
    fetcher: () =>
      Promise.resolve(new Response("private error", { status: 401 })),
  },
  {
    name: "429",
    code: "rate_limit",
    fetcher: () => Promise.resolve(new Response(null, { status: 429 })),
  },
  {
    name: "500",
    code: "upstream",
    fetcher: () => Promise.resolve(new Response(null, { status: 500 })),
  },
  {
    name: "timeout",
    code: "timeout",
    timeoutMs: 5,
    fetcher: (_, init) =>
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error("no abort")), 1000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        }, { once: true });
      }),
  },
  {
    name: "invalid output",
    code: "invalid_output",
    fetcher: () => Promise.resolve(reply({ fortune: "  " })),
  },
  {
    name: "date-prefixed output",
    code: "invalid_output",
    fetcher: () =>
      Promise.resolve(reply({ fortune: "12月11日 13:25、寝ている。" })),
  },
  {
    name: "time-prefixed output",
    code: "invalid_output",
    fetcher: () => Promise.resolve(reply({ fortune: "13:25、寝ている。" })),
  },
  {
    name: "fortune-telling tone",
    code: "invalid_output",
    fetcher: () =>
      Promise.resolve(
        reply({ fortune: "明日のあなたは、小さな発見をするでしょう。" }),
      ),
  },
  {
    name: "too long output",
    code: "invalid_output",
    fetcher: () => Promise.resolve(reply({ fortune: "あ".repeat(60) + "。" })),
  },
  {
    name: "malformed target time",
    code: "configuration",
    fetcher: noNetwork,
    targetTime: "13:27",
  },
  {
    name: "malformed output",
    code: "invalid_output",
    fetcher: () => Promise.resolve(new Response("not JSON")),
  },
  {
    name: "missing API key",
    code: "configuration",
    apiKey: "",
    fetcher: noNetwork,
  },
];

for (
  const { name, code, fetcher, apiKey, timeoutMs, targetTime } of failureCases
) {
  Deno.test(`${name} preserves the draft and alerts without private data`, async () => {
    const originalError = console.error;
    const messages: string[] = [];
    console.error = (message: string) => messages.push(message);
    try {
      const result = await generateFortune({
        ...input,
        targetTime: targetTime ?? input.targetTime,
      }, {
        ...live,
        apiKey: apiKey ?? live.apiKey,
        fetcher,
        timeoutMs,
      });
      assert.deepEqual(result, {
        body: input.draftBody,
        bodySource: "fallback_draft",
        llmErrorCode: code,
      });
      assert.deepEqual(messages.map((message) => JSON.parse(message)), [{
        tag: "[OTUGE_ALERT]",
        event: "llm_fallback",
        slotKind: "initial",
        errorCode: code,
        model: live.model,
      }]);
    } finally {
      console.error = originalError;
    }
  });
}

Deno.test("ineligible consent makes zero requests and produces no fallback", async () => {
  let sent = 0;
  const fetcher: typeof fetch = () => {
    sent++;
    return Promise.resolve(reply({ fortune: "unexpected" }));
  };
  const ineligible = { ...input, consentValid: false };
  assert.equal(await generateFortune(ineligible, { ...live, fetcher }), null);
  assert.equal(
    await generateFortune(ineligible, { ...live, mode: "mock", fetcher }),
    null,
  );
  assert.equal(
    await generateFortune(ineligible, { ...live, apiKey: undefined, fetcher }),
    null,
  );
  assert.equal(sent, 0);
});

Deno.test("short observational bodies are accepted as-is", async () => {
  for (const fortune of ["寝ている。", "  湯を沸かす。  "]) {
    const result = await generateFortune(input, {
      ...live,
      fetcher: () => Promise.resolve(reply({ fortune })),
    });
    assert.deepEqual(result, {
      body: fortune.trim(),
      bodySource: "llm",
      llmErrorCode: null,
    });
  }
});

Deno.test("style guard accepts designer examples and rejects unsafe forms", () => {
  for (
    const ok of [
      "寝ている。",
      "普段通話することは少ない人と、ぎこちなく通話する。",
      "提出期限が迫った大学の課題に、必死に取り組んでいる。",
      "今日中に使い切らないといけない食材を見つける。",
    ]
  ) assert.equal(validateFortuneBody(ok), ok);
  for (
    const ng of [
      "12月11日 13:25、寝ている。",
      "１２月１１日、寝ている。",
      "寝ている",
      "寝ています。",
      "寝ていた。",
      "小さな発見がありそう。",
      "あなたは、寝ている。",
      "寝ている。\n起きる。",
      "（趣味）をしている。",
      "寝る。",
    ]
  ) assert.equal(validateFortuneBody(ng), undefined, ng);
});

Deno.test("a snapshot frozen under the old consent (no gender/age) sends only the old items", async () => {
  let sent: Record<string, unknown> | undefined;
  const fetcher: typeof fetch = (_url, init) => {
    sent = JSON.parse(JSON.parse(String(init?.body)).input);
    return Promise.resolve(reply({ fortune: "寝ている。" }));
  };
  const legacy = {
    ...input,
    profile: { occupation: "架空の研究職", about: "散歩が好き" },
  };
  await generateFortune(legacy, { ...live, fetcher });
  assert.deepEqual(Object.keys(sent ?? {}), [
    "targetDate",
    "targetTime",
    "occupation",
    "about",
    "poseDescription",
    "draftBody",
  ]);
});

Deno.test("request input drops empty gender and implausible ages", () => {
  for (const age of [-1, 1.5, 150, Number.NaN]) {
    const built = buildFortuneRequestInput({
      ...input,
      profile: { ...input.profile, gender: "  ", age },
    });
    assert.ok(!("gender" in built), `gender with age ${age}`);
    assert.ok(!("age" in built), `age ${age}`);
  }
  assert.equal(
    buildFortuneRequestInput({ ...input, profile: { ...input.profile, age: 0 } }).age,
    0,
  );
});

Deno.test("instructions tell the model not to write gender or age", () => {
  assert.match(FORTUNE_INSTRUCTIONS, /性別（gender）・年齢（age）/);
  assert.match(FORTUNE_INSTRUCTIONS, /本文に性別・年齢・年代を書かず/);
});
