import assert from "node:assert/strict";
import {
  CONSENT_CONTEXT_FIELDS,
  CONSENT_FIELDS,
  CONSENT_FIELDS_VERSION,
  CONSENT_NOTICE_VERSION,
  type OtugeConfig,
} from "../_shared/config.ts";
import { ApiError } from "./http.ts";
import { handlePutProfile, validateBirthDate } from "./profile.ts";

// Validation fails before any DB call, so this config never reaches a server.
const config = {
  supabaseUrl: "http://127.0.0.1:9",
  supabaseServiceRoleKey: "fixture",
  consent: {
    noticeVersion: CONSENT_NOTICE_VERSION,
    fieldsVersion: CONSENT_FIELDS_VERSION,
  },
} as unknown as OtugeConfig;

const valid = {
  occupation: "架空の研究職",
  about: "散歩が好き",
  gender: "回答しない",
  birthDate: "1992-04-01",
};

async function fieldErrorsOf(payload: unknown): Promise<Record<string, string>> {
  const req = new Request("http://local/profile", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  try {
    await handlePutProfile(req, "00000000-0000-0000-0000-000000000000", config);
  } catch (error) {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 422);
    return error.fieldErrors ?? {};
  }
  assert.fail("expected 422");
}

Deno.test("PUT /profile requires all four items (D-13)", async () => {
  assert.deepEqual(
    await fieldErrorsOf({ ...valid, gender: null, birthDate: null }),
    { gender: "required", birthDate: "required" },
  );
  assert.deepEqual(
    await fieldErrorsOf({ occupation: "x", about: "y" }),
    { gender: "required", birthDate: "required" },
  );
  assert.deepEqual(
    await fieldErrorsOf({ ...valid, gender: "  ", birthDate: "" }),
    { gender: "required", birthDate: "required" },
  );
  assert.deepEqual(
    await fieldErrorsOf({ ...valid, occupation: " ", about: null }),
    { occupation: "required", about: "required" },
  );
});

Deno.test("birth date: format, range and no future date (JST)", () => {
  const check = (raw: unknown, today = "2026-12-12") => {
    const errors: Record<string, string> = {};
    const value = validateBirthDate(raw, errors, today);
    return value ?? errors.birthDate;
  };
  assert.equal(check("1992-04-01"), "1992-04-01");
  assert.equal(check("1900-01-01"), "1900-01-01");
  assert.equal(check("2026-12-12"), "2026-12-12", "today is allowed");
  assert.equal(check("2026-12-13"), "invalid_date", "future is rejected");
  assert.equal(check("1899-12-31"), "invalid_date");
  assert.equal(check("2023-02-29"), "invalid_date", "non-existent day");
  assert.equal(check("2024-02-29"), "2024-02-29");
  assert.equal(check("1992/04/01"), "invalid_date");
  assert.equal(check(19920401), "invalid_date");
  assert.equal(check(undefined), "required");
});

Deno.test("consent lists exactly the sent items and a new version", () => {
  assert.deepEqual([...CONSENT_FIELDS], ["occupation", "about", "gender", "age"]);
  assert.ok(!CONSENT_FIELDS.includes("birthDate" as never));
  assert.deepEqual([...CONSENT_CONTEXT_FIELDS], [
    "poseDescription",
    "draftBody",
    "targetDateTime",
  ]);
  // The 0002-era consent ("2026-12-08.v1") must no longer be accepted.
  assert.notEqual(CONSENT_NOTICE_VERSION, "2026-12-08.v1");
  assert.notEqual(CONSENT_FIELDS_VERSION, "2026-12-08.v1");
});
