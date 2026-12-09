import type { OtugeConfig } from "../_shared/config.ts";
import { tryReserveAndTriggerInitial } from "./dispatch-trigger.ts";
import { ApiError, createStatelessClient, parseJsonObject } from "./http.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_AVATAR_MEDIA_TYPE = "application/octet-stream";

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

  const existingRes = await adminClient
    .from("avatar_versions")
    .select("id, object_key")
    .eq("user_id", ownerUserId)
    .eq("request_key", requestKey)
    .maybeSingle();

  if (existingRes.error) {
    console.error(
      `[otuge-api] query_failed:avatar_versions:${existingRes.error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  if (existingRes.data) {
    return {
      uploadId: existingRes.data.id,
      bucket: "avatars",
      objectKey: existingRes.data.object_key,
    };
  }

  const uploadId = crypto.randomUUID();
  const objectKey = `${ownerUserId}/${uploadId}.gvrm`;

  const insertRes = await adminClient
    .from("avatar_versions")
    .insert({
      id: uploadId,
      user_id: ownerUserId,
      bucket_id: config.storage.avatarsBucket,
      object_key: objectKey,
      byte_size: byteSize,
      media_type: mediaType,
      request_key: requestKey,
      status: "uploading",
    })
    .select("id, object_key")
    .single();

  if (insertRes.error) {
    // Handle concurrent identical requestKey insert race cleanly.
    if (insertRes.error.code === "23505") {
      const retryRes = await adminClient
        .from("avatar_versions")
        .select("id, object_key")
        .eq("user_id", ownerUserId)
        .eq("request_key", requestKey)
        .maybeSingle();

      if (retryRes.data) {
        return {
          uploadId: retryRes.data.id,
          bucket: "avatars",
          objectKey: retryRes.data.object_key,
        };
      }
    }

    console.error(
      `[otuge-api] insert_failed:avatar_versions:${insertRes.error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  return {
    uploadId: insertRes.data.id,
    bucket: "avatars",
    objectKey: insertRes.data.object_key,
  };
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
    .select("id, object_key, status")
    .eq("id", uploadIdParam)
    .eq("user_id", ownerUserId)
    .maybeSingle();

  if (avatarRes.error) {
    console.error(
      `[otuge-api] query_failed:avatar_versions:${avatarRes.error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  const avatarRow = avatarRes.data;
  if (!avatarRow) {
    throw new ApiError(404, "not_found");
  }

  if (avatarRow.status === "ready") {
    // Idempotent retry: do NOT rewind profiles.active_avatar_version_id to an older version.
    await tryReserveAndTriggerInitial(adminClient, ownerUserId, config);
    return { avatarId: avatarRow.id };
  }

  const fileName = `${avatarRow.id}.gvrm`;
  const expectedKey = `${ownerUserId}/${fileName}`;
  if (avatarRow.object_key !== expectedKey) {
    throw new ApiError(409, "avatar_object_missing");
  }

  const listRes = await adminClient.storage
    .from(config.storage.avatarsBucket)
    .list(ownerUserId, {
      limit: 100,
      search: fileName,
    });

  if (listRes.error) {
    console.error("[otuge-api] storage_list_failed:avatars");
    throw new ApiError(503, "service_unavailable");
  }

  const matchedFile = listRes.data?.find((item) => item.name === fileName);
  if (!matchedFile) {
    throw new ApiError(409, "avatar_object_missing");
  }

  const uploadedSize = (matchedFile.metadata as { size?: unknown } | null)?.size;
  if (
    typeof uploadedSize === "number" &&
    (uploadedSize <= 0 || uploadedSize > config.storage.maxAvatarBytes)
  ) {
    throw new ApiError(422, "invalid_input", { byteSize: "out_of_range" });
  }

  // Atomically claim the uploading -> ready transition so only the first finish updates active_avatar_version_id.
  const readyRes = await adminClient
    .from("avatar_versions")
    .update({
      status: "ready",
      registered_at: new Date().toISOString(),
    })
    .eq("id", avatarRow.id)
    .eq("user_id", ownerUserId)
    .eq("status", "uploading")
    .select("id")
    .maybeSingle();

  if (readyRes.error) {
    console.error(
      `[otuge-api] update_failed:avatar_versions:${readyRes.error.code ?? "unknown"}`,
    );
    throw new ApiError(503, "service_unavailable");
  }

  if (readyRes.data) {
    const profileRes = await adminClient
      .from("profiles")
      .upsert(
        {
          user_id: ownerUserId,
          active_avatar_version_id: avatarRow.id,
        },
        { onConflict: "user_id" },
      );

    if (profileRes.error) {
      console.error(
        `[otuge-api] upsert_failed:profiles:${profileRes.error.code ?? "unknown"}`,
      );
      throw new ApiError(503, "service_unavailable");
    }
  }

  await tryReserveAndTriggerInitial(adminClient, ownerUserId, config);

  return { avatarId: avatarRow.id };
}
