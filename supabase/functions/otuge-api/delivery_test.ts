import assert from "node:assert/strict";
import {
  computeInitialStatus,
  type DeliveryResponse,
  isDeliverySuspended,
  parseDeliveryInput,
  toDeliveryResponse,
} from "./delivery.ts";
import { ApiError } from "./http.ts";

const TODAY = "2026-12-10";

Deno.test("toDeliveryResponse: stopped, waiting for resume and active", () => {
  assert.deepEqual(
    toDeliveryResponse({ delivery_enabled: false, resume_on: null }, TODAY),
    { enabled: false, resumeOn: null },
  );
  assert.deepEqual(
    toDeliveryResponse(
      { delivery_enabled: true, resume_on: "2026-12-11" },
      TODAY,
    ),
    { enabled: true, resumeOn: "2026-12-11" },
  );
  assert.deepEqual(
    toDeliveryResponse({ delivery_enabled: true, resume_on: null }, TODAY),
    { enabled: true, resumeOn: null },
  );
  // No row yet: the DB default (enabled) applies.
  assert.deepEqual(toDeliveryResponse(null, TODAY), {
    enabled: true,
    resumeOn: null,
  });
});

Deno.test("toDeliveryResponse: the resume day itself and later days are active (JST date compare)", () => {
  const row = { delivery_enabled: true, resume_on: "2026-12-11" };
  assert.deepEqual(toDeliveryResponse(row, "2026-12-11").resumeOn, null);
  assert.deepEqual(toDeliveryResponse(row, "2026-12-12").resumeOn, null);
  // Month and year boundaries compare as calendar dates.
  assert.deepEqual(
    toDeliveryResponse(
      { delivery_enabled: true, resume_on: "2027-01-01" },
      "2026-12-31",
    ).resumeOn,
    "2027-01-01",
  );
});

Deno.test("isDeliverySuspended matches GET /fortunes/latest 'stopped'", () => {
  assert.deepEqual(isDeliverySuspended({ enabled: false, resumeOn: null }), true);
  assert.deepEqual(
    isDeliverySuspended({ enabled: true, resumeOn: "2026-12-11" }),
    true,
  );
  assert.deepEqual(isDeliverySuspended({ enabled: true, resumeOn: null }), false);
});

Deno.test("parseDeliveryInput accepts only a boolean enabled", () => {
  assert.deepEqual(parseDeliveryInput({ enabled: false }), { enabled: false });
  assert.deepEqual(parseDeliveryInput({ enabled: true }), { enabled: true });
  for (const bad of [{}, { enabled: "false" }, { enabled: null }, { enabled: 0 }]) {
    assert.throws(
      () => parseDeliveryInput(bad as Record<string, unknown>),
      (error: unknown) =>
        error instanceof ApiError && error.status === 422 &&
        error.fieldErrors?.enabled === "required",
    );
  }
});

Deno.test("computeInitialStatus follows the delivery state", () => {
  const ready = {
    profile: {
      occupation: "研究者",
      about: "散歩",
      gender: "回答しない",
      birthDate: "1990-01-01",
    },
    consentAccepted: true,
    avatar: { id: "avatar" },
    initialCompletedDate: null,
  };
  const active: DeliveryResponse = { enabled: true, resumeOn: null };
  const stopped: DeliveryResponse = { enabled: false, resumeOn: null };
  const waiting: DeliveryResponse = { enabled: true, resumeOn: "2026-12-11" };

  for (const slot of ["scheduled", "generating", "ready", "failed", "paused"]) {
    assert.deepEqual(
      computeInitialStatus({ ...ready, delivery: stopped, initialSlotStatus: slot }),
      "paused",
      `stopped/${slot}`,
    );
    assert.deepEqual(
      computeInitialStatus({ ...ready, delivery: waiting, initialSlotStatus: slot }),
      "paused",
      `waiting/${slot}`,
    );
  }
  // Resume day reached: the same slot is about to be scheduled again.
  assert.deepEqual(
    computeInitialStatus({ ...ready, delivery: active, initialSlotStatus: "paused" }),
    "processing",
  );
  assert.deepEqual(
    computeInitialStatus({
      ...ready,
      consentAccepted: false,
      delivery: active,
      initialSlotStatus: "paused",
    }),
    "missing_requirements",
  );
  // Published results stay completed while stopped (the fortune itself is hidden elsewhere).
  assert.deepEqual(
    computeInitialStatus({
      ...ready,
      delivery: stopped,
      initialCompletedDate: "2026-12-09",
      initialSlotStatus: "published",
    }),
    "completed",
  );
  // No slot yet.
  assert.deepEqual(
    computeInitialStatus({ ...ready, delivery: waiting, initialSlotStatus: null }),
    "paused",
  );
  assert.deepEqual(
    computeInitialStatus({ ...ready, delivery: active, initialSlotStatus: null }),
    "processing",
  );
  assert.deepEqual(
    computeInitialStatus({ ...ready, delivery: active, initialSlotStatus: "failed" }),
    "failed",
  );
});

Deno.test("computeInitialStatus requires gender and birth date (D-13)", () => {
  const base = {
    profile: {
      occupation: "研究者",
      about: "散歩",
      gender: "女性",
      birthDate: "1990-01-01",
    },
    consentAccepted: true,
    avatar: { id: "avatar" },
    delivery: { enabled: true, resumeOn: null },
    initialCompletedDate: null,
    initialSlotStatus: null,
  };
  assert.equal(computeInitialStatus(base), "processing");
  for (const missing of ["gender", "birthDate"] as const) {
    assert.equal(
      computeInitialStatus({ ...base, profile: { ...base.profile, [missing]: null } }),
      "missing_requirements",
      missing,
    );
  }
  // An already published fortune stays completed even if the profile is incomplete.
  assert.equal(
    computeInitialStatus({
      ...base,
      profile: { ...base.profile, gender: null },
      consentAccepted: false,
      initialCompletedDate: "2026-12-10",
      initialSlotStatus: "published",
    }),
    "completed",
  );
});
