import type { OtugeConfig } from "../_shared/config.ts";
import { triggerInitial } from "./dispatch-trigger.ts";
import {
  createStorageRangeFetcher,
  createStorageStreamFetcher,
  gvrmFetchErrorForLog,
  gvrmReasonForLog,
  validateGvrmArchive,
} from "./gvrm-validator.ts";
import { ApiError, createStatelessClient, parseJsonObject } from "./http.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_AVATAR_MEDIA_TYPE = "application/octet-stream";
// Unfinished ("uploading") reservations one user may hold at a time. Registered avatars never count.
export const AVATAR_PENDING_UPLOAD_LIMIT = 2;
// An unfinished reservation older than this no longer counts: the next reservation releases it and
// queues its object for deletion (the 24-hour collection in 0007 still covers users who never return).
export const AVATAR_PENDING_UPLOAD_TTL_SECONDS = 30 * 60;
// New reservations one user may create in the last AVATAR_UPLOAD_ATTEMPT_WINDOW_SECONDS. Same-key retries
// and refused requests do not count; released (422) reservations still do (0011_avatar_upload_attempts.sql).
export const AVATAR_UPLOAD_ATTEMPT_LIMIT = 20;
export const AVATAR_UPLOAD_ATTEMPT_WINDOW_SECONDS = 60 * 60;

export interface AvatarUploadStartResponse {
  uploadId: string;
  bucket: "avatars";
  objectKey: string;
}

export interface AvatarUploadFinishResponse {
  avatarId: string;
}

function validateUploadStartInput(
  payload: Record<string, unknown>,
  maxAvatarBytes: number,
): { byteSize: number; mediaType: string; requestKey: string } {
  const fieldErrors: Record<string, string> = {};

  const rawByteSize = payload.byteSize;
  let byteSize = 0;
  if (
    typeof rawByteSize !== "number" ||
    !Number.isInteger(rawByteSize) ||
    rawByteSize < 1 ||
    rawByteSize > maxAvatarBytes
  ) {
    fieldErrors.byteSize = "out_of_range";
  } else {
    byteSize = rawByteSize;
  }

  let mediaType = DEFAULT_AVATAR_MEDIA_TYPE;
  if (payload.mediaType !== undefined) {
    if (typeof payload.mediaType !== "string") {
      fieldErrors.mediaType = "invalid";
    } else {
      const trimmed = payload.mediaType.trim();
      if (trimmed.length === 0 || trimmed.length > 200) {
        fieldErrors.mediaType = "invalid";
      } else if (trimmed.toLowerCase().includes("ply")) {
        fieldErrors.mediaType = "ply_not_allowed";
      } else {
        mediaType = trimmed;
      }
    }
  }

  let requestKey = "";
  if (typeof payload.requestKey !== "string") {
    fieldErrors.requestKey = "required";
  } else {
    const trimmed = payload.requestKey.trim();
    if (trimmed.length === 0 || trimmed.length > 200) {
      fieldErrors.requestKey = "required";
    } else if (trimmed.toLowerCase().endsWith(".ply")) {
      fieldErrors.requestKey = "ply_not_allowed";
    } else {
      requestKey = trimmed;
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw new ApiError(422, "invalid_input", fieldErrors);
  }

  return { byteSize, mediaType, requestKey };
}

export async function handlePostAvatarUpload(
  req: Request,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<AvatarUploadStartResponse> {
  const payload = await parseJsonObject(req);
  const { byteSize, mediaType, requestKey } = validateUploadStartInput(
    payload,
    config.storage.maxAvatarBytes,
  );

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  // One atomic step under the user's row lock: a repeated requestKey returns its reservation, expired
  // unfinished reservations are released (their objects queued for deletion), and a new reservation
  // is refused while AVATAR_PENDING_UPLOAD_LIMIT unfinished ones remain (0009_avatar_upload_limit.sql).
  const { data, error } = await adminClient.rpc("reserve_avatar_upload", {
    p_user_id: ownerUserId,
    p_request_key: requestKey,
    p_byte_size: byteSize,
    p_media_type: mediaType,
    p_max_pending: AVATAR_PENDING_UPLOAD_LIMIT,
    p_pending_ttl: `${AVATAR_PENDING_UPLOAD_TTL_SECONDS} seconds`,
    p_max_attempts: AVATAR_UPLOAD_ATTEMPT_LIMIT,
    p_attempt_window: `${AVATAR_UPLOAD_ATTEMPT_WINDOW_SECONDS} seconds`,
  });

  if (error) {
    console.error(`[otuge-api] reserve_avatar_failed:${error.code ?? "unknown"}`);
    throw new ApiError(503, "service_unavailable");
  }

  return toUploadStartResponse(data);
}

// Maps the reserve_avatar_upload result to the API response or error (pure, unit-tested).
export function toUploadStartResponse(data: unknown): AvatarUploadStartResponse {
  const row = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (row.status === "limit_reached") {
    // Counts only, no ids: lets operators see how often the limit is hit.
    console.warn(
      `[otuge-api] avatar_upload_limit_reached:pending=${Number(row.pending) || 0}`,
    );
    throw new ApiError(429, "avatar_upload_limit");
  }
  if (row.status === "attempt_limit") {
    console.warn(
      `[otuge-api] avatar_attempt_limit_reached:attempts=${Number(row.attempts) || 0}`,
    );
    throw new ApiError(429, "avatar_attempt_limit");
  }
  if (
    (row.status !== "reserved" && row.status !== "existing") ||
    typeof row.upload_id !== "string" ||
    typeof row.object_key !== "string"
  ) {
    console.error("[otuge-api] reserve_avatar_failed:unexpected_status");
    throw new ApiError(503, "service_unavailable");
  }
  return { uploadId: row.upload_id, bucket: "avatars", objectKey: row.object_key };
}

// Frees the place of a reservation whose file was refused, so the user can retry at once. Best effort:
// if it fails, the reservation is released on expiry by the next reservation or by the 24-hour collection.
async function releaseRefusedUpload(
  adminClient: ReturnType<typeof createStatelessClient>,
  ownerUserId: string,
  uploadId: string,
): Promise<void> {
  const { error } = await adminClient.rpc("release_avatar_upload", {
    p_user_id: ownerUserId,
    p_upload_id: uploadId,
  });
  if (error) {
    console.error(`[otuge-api] release_avatar_failed:${error.code ?? "unknown"}`);
  }
}

export async function handlePostAvatarUploadFinish(
  uploadIdParam: string,
  ownerUserId: string,
  config: OtugeConfig,
): Promise<AvatarUploadFinishResponse> {
  if (!UUID_RE.test(uploadIdParam)) {
    throw new ApiError(404, "not_found");
  }

  const adminClient = createStatelessClient(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
  );

  const avatarRes = await adminClient
    .from("avatar_versions")
    .select("id, bucket_id, object_key, byte_size, status")
    .eq("id", uploadIdParam)
    .eq("user_id", ownerUserId)
    .maybeSingle();

  if (avatarRes.error) {
    console.error(
      `[otuge-api] query_failed:avatar_versions:${
        avatarRes.error.code ?? "unknown"
      }`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  if (!avatarRes.data) {
    throw new ApiError(404, "not_found");
  }

  if (avatarRes.data.status !== "ready") {
    let validation;
    const startedAt = performance.now();
    try {
      validation = await validateGvrmArchive(
        avatarRes.data.byte_size,
        createStorageRangeFetcher(
          config,
          avatarRes.data.bucket_id,
          avatarRes.data.object_key,
        ),
        {
          fetchStream: createStorageStreamFetcher(
            config,
            avatarRes.data.bucket_id,
            avatarRes.data.object_key,
          ),
        },
      );
    } catch (err) {
      console.error(`[otuge-api] gvrm_validation_io_failed:${gvrmFetchErrorForLog(err)}`);
      throw new ApiError(503, "service_unavailable");
    }

    if (!validation.ok) {
      if (validation.kind === "missing") {
        throw new ApiError(409, "avatar_object_missing");
      }
      await releaseRefusedUpload(adminClient, ownerUserId, avatarRes.data.id);
      if (validation.kind === "size_mismatch") {
        throw new ApiError(422, "invalid_input", { byteSize: "size_mismatch" });
      }
      // Known codes only; entry names other than the required three become "other".
      console.warn(`[otuge-api] gvrm_validation_rejected:${gvrmReasonForLog(validation.reason)}`);
      throw new ApiError(422, "invalid_input", { file: "invalid_gvrm" });
    }
    // Sizes and timing only (no ids or paths), to compare STORE and DEFLATE costs in the cloud logs.
    console.info(
      `[otuge-api] gvrm_validated:methods=${validation.summary.methods.join("+")}` +
        ` bytes=${avatarRes.data.byte_size} uncompressed=${validation.summary.uncompressedBytes}` +
        ` ms=${Math.round(performance.now() - startedAt)}`,
    );
  }

  const { data, error } = await adminClient.rpc("finish_avatar_upload", {
    p_user_id: ownerUserId,
    p_upload_id: uploadIdParam,
    p_required_notice_version: config.consent.noticeVersion,
    p_required_fields_version: config.consent.fieldsVersion,
  });

  if (error) {
    console.error(
      `[otuge-api] finish_avatar_failed:${error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  const status = typeof data?.status === "string" ? data.status : null;
  switch (status) {
    case "ready":
      if (data.should_dispatch === true) {
        await triggerInitial(ownerUserId, config);
      }
      return { avatarId: uploadIdParam.toLowerCase() };
    case "not_found":
      throw new ApiError(404, "not_found");
    case "avatar_object_missing":
      throw new ApiError(409, "avatar_object_missing");
    case "invalid_size":
      await releaseRefusedUpload(adminClient, ownerUserId, uploadIdParam);
      throw new ApiError(422, "invalid_input", { byteSize: "size_mismatch" });
    default:
      console.error("[otuge-api] finish_avatar_failed:unexpected_status");
      throw new ApiError(503, "service_unavailable");
  }
}
