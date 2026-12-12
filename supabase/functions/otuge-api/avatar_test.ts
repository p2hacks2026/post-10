import assert from "node:assert/strict";
import {
  AVATAR_PENDING_UPLOAD_LIMIT,
  AVATAR_UPLOAD_ATTEMPT_LIMIT,
  AVATAR_UPLOAD_ATTEMPT_WINDOW_SECONDS,
  AVATAR_PENDING_UPLOAD_TTL_SECONDS,
  toUploadStartResponse,
} from "./avatar.ts";
import { ApiError } from "./http.ts";

const ID = "11111111-2222-4333-8444-555555555555";
const KEY = `00000000-0000-0000-0000-000000000001/${ID}.gvrm`;

function quiet<T>(fn: () => T): T {
  const { warn, error } = console;
  console.warn = () => {};
  console.error = () => {};
  try {
    return fn();
  } finally {
    console.warn = warn;
    console.error = error;
  }
}

Deno.test("policy values: two unfinished reservations, released after 30 minutes", () => {
  assert.equal(AVATAR_PENDING_UPLOAD_LIMIT, 2);
  assert.equal(AVATAR_PENDING_UPLOAD_TTL_SECONDS, 1800);
});

Deno.test("reserved and existing reservations keep the response shape", () => {
  for (const status of ["reserved", "existing"]) {
    assert.deepEqual(
      toUploadStartResponse({ status, upload_id: ID, object_key: KEY, released: 0 }),
      { uploadId: ID, bucket: "avatars", objectKey: KEY },
    );
  }
});

Deno.test("limit_reached becomes 429 avatar_upload_limit, logging only the count", () => {
  const logs: string[] = [];
  const { warn } = console;
  console.warn = (line: string) => logs.push(line);
  try {
    assert.throws(
      () => toUploadStartResponse({ status: "limit_reached", pending: 2, retry_after_seconds: 1680 }),
      (err) => err instanceof ApiError && err.status === 429 && err.code === "avatar_upload_limit" &&
        err.fieldErrors === undefined,
    );
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(logs, ["[otuge-api] avatar_upload_limit_reached:pending=2"]);
});

Deno.test("unexpected results become 503 without echoing the payload", () => {
  for (const data of [null, "x", {}, { status: "reserved" }, { status: "other", upload_id: ID, object_key: KEY }]) {
    quiet(() =>
      assert.throws(
        () => toUploadStartResponse(data),
        (err) => err instanceof ApiError && err.status === 503 && err.code === "service_unavailable",
      )
    );
  }
});

Deno.test("attempt policy values: 20 new reservations per hour", () => {
  assert.equal(AVATAR_UPLOAD_ATTEMPT_LIMIT, 20);
  assert.equal(AVATAR_UPLOAD_ATTEMPT_WINDOW_SECONDS, 3600);
});

Deno.test("attempt_limit becomes 429 avatar_attempt_limit, logging only the count", () => {
  const logs: string[] = [];
  const { warn } = console;
  console.warn = (line: string) => logs.push(line);
  try {
    assert.throws(
      () => toUploadStartResponse({ status: "attempt_limit", attempts: 20, retry_after_seconds: 900 }),
      (err) => err instanceof ApiError && err.status === 429 && err.code === "avatar_attempt_limit" &&
        err.fieldErrors === undefined,
    );
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(logs, ["[otuge-api] avatar_attempt_limit_reached:attempts=20"]);
});

Deno.test("a reservation that reports its attempt count keeps the response shape", () => {
  assert.deepEqual(
    toUploadStartResponse({ status: "reserved", upload_id: ID, object_key: KEY, released: 0, attempts: 20 }),
    { uploadId: ID, bucket: "avatars", objectKey: KEY },
  );
});
