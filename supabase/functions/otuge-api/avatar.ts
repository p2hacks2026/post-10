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
      `[otuge-api] query_failed:avatar_versions:${
        existingRes.error.code ?? "unknown"
      }`,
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
      `[otuge-api] insert_failed:avatar_versions:${
        insertRes.error.code ?? "unknown"
      }`,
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

  const { data, error } = await adminClient.rpc("finish_avatar_upload", {
    p_user_id: ownerUserId,
    p_upload_id: uploadIdParam,
  });

  switch (data) {
    case "ready":
      await tryReserveAndTriggerInitial(adminClient, ownerUserId, config);
      return { avatarId: uploadIdParam.toLowerCase() };
    case "not_found":
      throw new ApiError(404, "not_found");
    case "avatar_object_missing":
      throw new ApiError(409, data);
    case "invalid_size":
      throw new ApiError(422, "invalid_input", { byteSize: "size_mismatch" });
    default:
      console.error(
        `[otuge-api] finish_avatar_failed:${error?.code ?? "unknown"}`,
      );
      throw new ApiError(503, "service_unavailable");
  }
}
