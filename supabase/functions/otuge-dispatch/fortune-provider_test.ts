import assert from "node:assert/strict";
import {
  type FortuneInput,
  generateFortune,
  type LlmErrorCode,
} from "./fortune-provider.ts";

const input: FortuneInput = {
  slotKind: "initial",
  consentValid: true,
  profile: { occupation: "架空の研究職", about: "散歩が好き" },
  poseDescription: "片手を上げて足元を見る",
  draftBody: "  明日の帰り道で小さな発見がありそう。  ",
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

Deno.test("mock is deterministic and does not contact OpenAI", async () => {
  const options = { ...live, mode: "mock" as const, fetcher: noNetwork };
  const result = await generateFortune(input, options);
  assert.ok(result);
  assert.equal(result.bodySource, "llm");
  assert.match(
    result.body,
    /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}、。]{40,60}$/u,
  );
  assert.deepEqual(result, await generateFortune(input, options));
});

Deno.test("200 Responses API sends only consented fields and returns the structured fortune", async () => {
  const fortune = "明日の帰り道で小さな発見がありそう。";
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
    assert.deepEqual(request.text.format.schema.properties, {
      fortune: { type: "string" },
    });
    assert.deepEqual(JSON.parse(request.input), {
      occupation: input.profile.occupation,
      about: input.profile.about,
      poseDescription: input.poseDescription,
      draftBody: input.draftBody,
    });
    return Promise.resolve(reply({ fortune }));
  };
  const extraFields = {
    ...input,
    profile: {
      ...input.profile,
      birthDate: "1900-01-01",
      gender: "fixture",
      email: "fixture@example.test",
    },
    avatar: "fixture.gvrm",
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

for (const { name, code, fetcher, apiKey, timeoutMs } of failureCases) {
  Deno.test(`${name} preserves the draft and alerts without private data`, async () => {
    const originalError = console.error;
    const messages: string[] = [];
    console.error = (message: string) => messages.push(message);
    try {
      const result = await generateFortune(input, {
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
