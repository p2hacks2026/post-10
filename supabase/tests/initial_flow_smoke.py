"""Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import io
import json
import os
import re
import shlex
import struct
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import uuid
import zipfile
from zoneinfo import ZoneInfo


def build_synthetic_minimal_gvrm():
    """Dynamically build a few-hundred-byte uncompressed GVRM ZIP with no personal assets."""
    glb_header = b"glTF" + struct.pack("<II", 2, 12)
    ply_bytes = b"ply\nformat binary_little_endian 1.0\nend_header\n"
    json_bytes = b'{"modelScale":1.0}'
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("model.vrm", glb_header)
        zf.writestr("model.ply", ply_bytes)
        zf.writestr("data.json", json_bytes)
    return buf.getvalue()


def build_other_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("hello.txt", b"not a gvrm")
    return buf.getvalue()


def send(base, method, path, expected, key=None, token=None, payload=None, data=None):
    headers = {}
    if key:
        headers["apikey"] = key
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    elif data is not None:
        headers["Content-Type"] = "application/octet-stream"
    try:
        response = urlopen(Request(base + path, data, headers, method=method), timeout=20)
    except HTTPError as error:
        response = error
    with response:
        assert response.code == expected, (method, path, response.code, expected)
        content = response.read()
        body = json.loads(content) if "application/json" in response.headers.get(
            "Content-Type", ""
        ) else content
        return response.headers, body


def main():
    status = json.loads(subprocess.check_output(
        # CI pins the CLI version via OTUGE_SUPABASE_CLI; local runs keep using npx.
        [*shlex.split(os.environ.get("OTUGE_SUPABASE_CLI", "npx supabase")),
         "status", "--output-format", "json"], text=True
    ))
    base = status["API_URL"]
    assert urlparse(base).hostname in ("127.0.0.1", "localhost")
    service = status["SERVICE_ROLE_KEY"]
    anon = status["ANON_KEY"]

    def make_user():
        credentials = {
            "email": f"otuge-{uuid.uuid4()}@example.test",
            "password": str(uuid.uuid4()),
        }
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password",
                          200, anon, payload=credentials)
        return user["id"], session["access_token"]

    owner_id, token = make_user()
    _, other_token = make_user()

    def api(method, path, expected=200, payload=None, jwt=token):
        headers, result = send(base, method, "/functions/v1/otuge-api" + path,
                               expected, anon, jwt, payload)
        assert headers.get("Cache-Control") == "private, no-store", path
        return result

    dispatch = "/functions/v1/otuge-dispatch"
    send(base, "POST", dispatch, 401, anon, token, {"userId": owner_id})
    send(base, "POST", dispatch, 422, service, service, {"userId": "invalid"})
    assert api("GET", "/me")["initialStatus"] == "missing_requirements"
    assert api("POST", "/initial/retry", 409) == {"code": "initial_retry_unavailable"}
    assert api("GET", "/fortunes/latest") == {"status": "waiting"}

    # Fictional profile. Gender and birth date are required (D-13).
    profile = {"occupation": "研究者", "about": "散歩が好き", "gender": "回答しない", "birthDate": "1990-01-01"}
    for missing in ({"gender": None, "birthDate": None}, {"gender": "", "birthDate": ""}):
        invalid = api("PUT", "/profile", 422, {**profile, **missing})
        assert invalid["fieldErrors"] == {"gender": "required", "birthDate": "required"}, invalid
    assert api("PUT", "/profile", 422, {**profile, "birthDate": "2999-01-01"})["fieldErrors"] == {
        "birthDate": "invalid_date"}
    assert api("PUT", "/profile", payload=profile) == profile
    consent = api("GET", "/llm-consent")
    assert consent["accepted"] is False
    assert consent["provider"] == "OpenAI"
    assert consent["version"] == "2026-12-12.v2"
    assert consent["fields"] == ["occupation", "about", "gender", "age"]
    assert consent["contextFields"] == ["poseDescription", "draftBody", "targetDateTime"]
    for old in ("old", "2026-12-08.v1"):
        api("PUT", "/llm-consent", 409, {"version": old, "accepted": True})
    accepted = {"version": consent["version"], "accepted": True}
    assert api("PUT", "/llm-consent", payload=accepted) == accepted
    assert api("GET", "/fortunes/latest") == {"status": "waiting"}

    avatar = build_synthetic_minimal_gvrm()
    assert len(avatar) < 1024, len(avatar)

    # Reject invalid files (standalone PLY, plain text, other ZIP, truncated GVRM) before activation.
    invalid_samples = [
        ("standalone-ply", b"ply\nformat binary_little_endian 1.0\nend_header\n0123456789abcdef"),
        ("plain-text", b"synthetic GVRM fixture text that is not a valid archive"),
        ("other-zip", build_other_zip()),
        ("truncated-gvrm", avatar[:-12]),
    ]
    for label, bad_bytes in invalid_samples:
        bad_upload = api(
            "POST",
            "/avatars/uploads",
            payload={"byteSize": len(bad_bytes), "requestKey": f"bad-{label}"},
        )
        send(
            base,
            "POST",
            f"/storage/v1/object/{bad_upload['bucket']}/{bad_upload['objectKey']}",
            200,
            anon,
            token,
            data=bad_bytes,
        )
        rejected = api("POST", f"/avatars/uploads/{bad_upload['uploadId']}/finish", 422)
        assert rejected == {"code": "invalid_input", "fieldErrors": {"file": "invalid_gvrm"}}, (label, rejected)
    me_before_valid = api("GET", "/me")
    assert me_before_valid["avatar"] is None and me_before_valid["initialStatus"] == "missing_requirements"

    upload_params = {"byteSize": len(avatar), "requestKey": "initial-avatar"}
    upload = api("POST", "/avatars/uploads", payload=upload_params)
    assert api("POST", "/avatars/uploads", payload=upload_params) == upload
    finish_path = f"/avatars/uploads/{upload['uploadId']}/finish"
    api("POST", finish_path, 404, jwt=other_token)
    api("POST", finish_path, 409)
    send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}",
         200, anon, token, data=avatar)

    # Concurrent finish requests must converge on the same version and initial slot. Only one of them
    # validates the file (0013); the others answer 409 avatar_validation_in_progress or, once it is
    # registered, the same version. A later re-send returns the same version.
    def try_finish(_):
        request = Request(base + "/functions/v1/otuge-api" + finish_path, b"",
                          {"apikey": anon, "Authorization": f"Bearer {token}"}, method="POST")
        try:
            response = urlopen(request, timeout=20)
        except HTTPError as error:
            response = error
        with response:
            return response.code, json.loads(response.read())

    with ThreadPoolExecutor(max_workers=3) as pool:
        finishes = list(pool.map(try_finish, range(3)))
    assert all(
        result in ((200, {"avatarId": upload["uploadId"]}), (409, {"code": "avatar_validation_in_progress"}))
        for result in finishes
    ), finishes
    assert any(code == 200 for code, _ in finishes), finishes
    assert api("POST", finish_path) == {"avatarId": upload["uploadId"]}

    # Attempting to finish a corrupted file after a valid avatar is active must keep the existing active avatar.
    corrupt_replace = avatar[:-16]
    replace_upload = api(
        "POST",
        "/avatars/uploads",
        payload={"byteSize": len(corrupt_replace), "requestKey": "corrupt-replace"},
    )
    send(
        base,
        "POST",
        f"/storage/v1/object/{replace_upload['bucket']}/{replace_upload['objectKey']}",
        200,
        anon,
        token,
        data=corrupt_replace,
    )
    api("POST", f"/avatars/uploads/{replace_upload['uploadId']}/finish", 422)
    assert api("GET", "/me")["avatar"] == {"id": upload["uploadId"]}

    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest")
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest")
    assert latest["status"] == "published", api("GET", "/me")
    fortune = latest["fortune"]
    display_date = datetime.now(ZoneInfo("Asia/Tokyo")).date()
    assert fortune["publishDate"] == display_date.isoformat()
    target_date = display_date + timedelta(days=1)
    assert fortune["targetDate"] == target_date.isoformat()
    # targetAt is the fixed JST moment; body is "M月D日 HH:MM、本文" composed once by the BE.
    target_at = datetime.fromisoformat(fortune["targetAt"])
    assert target_at.utcoffset() == timedelta(hours=9), fortune["targetAt"]
    assert target_at.date() == target_date and target_at.minute % 5 == 0 and target_at.second == 0
    prefix = f"{target_at.month}月{target_at.day}日 {target_at:%H:%M}、"
    assert fortune["body"].startswith(prefix), fortune["body"]
    caption = fortune["body"][len(prefix):]
    assert 4 <= len(caption) <= 55 and caption.endswith("。"), caption
    assert not re.match(r"^\d{1,2}月|^\d{1,2}:", caption), "date must not be added twice"
    assert fortune["render"] == {
        "avatar": {"bucket": upload["bucket"], "objectKey": upload["objectKey"]},
        # pose_001 is a legacy pose without render settings (0005): render fields are null,
        # the body is still shown. assetUrl / frameSeconds are no longer returned.
        "pose": {"scenarioId": "pose_001", "poseId": "pose_001", "cameraId": "default",
                 "backgroundId": None, "camera": None, "staticPose": None},
        "image": None,
    }
    _, downloaded = send(base, "GET",
                         f"/storage/v1/object/authenticated/avatars/{upload['objectKey']}",
                         200, anon, token)
    assert downloaded == avatar

    assert api("GET", "/me")["initialStatus"] == "completed"
    api("PUT", "/profile", payload=profile)
    api("PUT", "/llm-consent", payload=accepted)
    api("POST", finish_path)
    api("POST", "/initial/retry", 409)
    assert api("GET", "/fortunes/latest") == latest
    assert api("GET", "/fortunes/latest", jwt=other_token) == {"status": "waiting"}

    for table in ("fortune_slots", "fortune_generation_inputs"):
        _, rows = send(base, "GET", f"/rest/v1/{table}", 200, anon, token)
        assert rows == [], table
    filters = f"user_id=eq.{owner_id}"
    _, slots = send(base, "GET",
                    f"/rest/v1/fortune_slots?{filters}&select=id,status,body_source",
                    200, service, service)
    assert slots == [{"id": fortune["id"], "status": "published", "body_source": "llm"}]
    _, inputs = send(base, "GET",
                     f"/rest/v1/fortune_generation_inputs?{filters}&select=profile_snapshot",
                     200, service, service)
    assert inputs == [{"profile_snapshot": None}]
    print("OTUGE initial-flow smoke test passed")


if __name__ == "__main__":
    main()
