"""PUT /delivery over HTTP. Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock.

Uses synthetic users (@example.test) only. The JST date is read from the DB clock, so a run that
crosses JST midnight may fail (same limitation as initial_flow_smoke.py).
"""

from datetime import datetime, timedelta
import json
import os
import shlex
import subprocess
import time
from urllib.parse import urlparse
import uuid
from zoneinfo import ZoneInfo

from initial_flow_smoke import build_synthetic_minimal_gvrm, send


def main():
    status = json.loads(subprocess.check_output(
        [*shlex.split(os.environ.get("OTUGE_SUPABASE_CLI", "npx supabase")),
         "status", "--output-format", "json"], text=True
    ))
    base = status["API_URL"]
    assert urlparse(base).hostname in ("127.0.0.1", "localhost")
    service = status["SERVICE_ROLE_KEY"]
    anon = status["ANON_KEY"]

    def make_user():
        credentials = {
            "email": f"otuge-delivery-{uuid.uuid4()}@example.test",
            "password": str(uuid.uuid4()),
        }
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password",
                          200, anon, payload=credentials)
        return user["id"], session["access_token"]

    def api(method, path, expected=200, payload=None, jwt=None):
        headers, result = send(base, method, "/functions/v1/otuge-api" + path,
                               expected, anon, jwt, payload)
        assert headers.get("Cache-Control") == "private, no-store", path
        return result

    def delivery_row(user_id):
        _, rows = send(base, "GET",
                       f"/rest/v1/user_delivery_states?user_id=eq.{user_id}"
                       "&select=delivery_enabled,resume_on,generation",
                       200, service, service)
        return rows[0]

    today = datetime.now(ZoneInfo("Asia/Tokyo")).date()
    tomorrow = (today + timedelta(days=1)).isoformat()

    owner_id, token = make_user()
    other_id, other_token = make_user()

    # Authentication and input validation.
    send(base, "PUT", "/functions/v1/otuge-api/delivery", 401, anon, None, {"enabled": False})
    send(base, "PUT", "/functions/v1/otuge-api/delivery", 401, anon, anon, {"enabled": False})
    api("GET", "/delivery", 405, jwt=token)
    for bad in ({}, {"enabled": "false"}, {"enabled": None}):
        assert api("PUT", "/delivery", 422, bad, jwt=token) == {
            "code": "invalid_input", "fieldErrors": {"enabled": "required"}}, bad

    # Register the owner and wait for the initial fortune (mock LLM).
    profile = {"occupation": "研究者", "about": "散歩が好き", "gender": "回答しない", "birthDate": "1990-01-01"}
    api("PUT", "/profile", payload=profile, jwt=token)
    consent = api("GET", "/llm-consent", jwt=token)
    api("PUT", "/llm-consent", payload={"version": consent["version"], "accepted": True}, jwt=token)
    avatar = build_synthetic_minimal_gvrm()
    upload = api("POST", "/avatars/uploads",
                 payload={"byteSize": len(avatar), "requestKey": "delivery-avatar"}, jwt=token)
    send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}",
         200, anon, token, data=avatar)
    api("POST", f"/avatars/uploads/{upload['uploadId']}/finish", jwt=token)
    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest", jwt=token)
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest", jwt=token)
    assert latest["status"] == "published", api("GET", "/me", jwt=token)

    # Stop: immediate, idempotent, hides the latest fortune but keeps it.
    generation = delivery_row(owner_id)["generation"]
    stopped = {"enabled": False, "resumeOn": None}
    assert api("PUT", "/delivery", payload={"enabled": False}, jwt=token) == stopped
    assert api("PUT", "/delivery", payload={"enabled": False}, jwt=token) == stopped
    assert delivery_row(owner_id)["generation"] == generation + 1, "repeated stop bumps once"
    me = api("GET", "/me", jwt=token)
    assert me["delivery"] == stopped and me["initialStatus"] == "completed", me
    assert api("GET", "/fortunes/latest", jwt=token) == {"status": "stopped"}
    api("POST", "/initial/retry", 409, jwt=token)

    # Other users are unaffected and cannot see or change the owner's state.
    assert api("GET", "/me", jwt=other_token)["delivery"] == {"enabled": True, "resumeOn": None}
    assert api("GET", "/fortunes/latest", jwt=other_token) == {"status": "waiting"}
    for table in ("fortune_slots", "user_delivery_states"):
        _, rows = send(base, "GET", f"/rest/v1/{table}?user_id=eq.{owner_id}", 200, anon, other_token)
        assert rows == [], table
    send(base, "PATCH", f"/rest/v1/user_delivery_states?user_id=eq.{other_id}", 403, anon, other_token,
         {"delivery_enabled": False})
    send(base, "POST", "/rest/v1/rpc/set_delivery_enabled", 403, anon, other_token,
         {"p_user_id": owner_id, "p_enabled": True})
    assert delivery_row(owner_id)["delivery_enabled"] is False

    # Resume: next JST day only, repeated requests keep the same day, still hidden today.
    waiting = {"enabled": True, "resumeOn": tomorrow}
    assert api("PUT", "/delivery", payload={"enabled": True}, jwt=token) == waiting
    assert api("PUT", "/delivery", payload={"enabled": True}, jwt=token) == waiting
    assert delivery_row(owner_id)["resume_on"] == tomorrow
    me = api("GET", "/me", jwt=token)
    assert me["delivery"] == waiting, me
    assert api("GET", "/fortunes/latest", jwt=token) == {"status": "stopped"}

    # Simulate the resume day by moving the stored date to today. D-02: the fortune published before
    # the stop is never shown again; the API waits for a new result. The old row is kept internally.
    send(base, "PATCH", f"/rest/v1/user_delivery_states?user_id=eq.{owner_id}", 204, service, service,
         {"resume_on": today.isoformat()})
    assert api("GET", "/me", jwt=token)["delivery"] == {"enabled": True, "resumeOn": None}
    assert api("GET", "/fortunes/latest", jwt=token) == {"status": "waiting"}
    _, kept = send(base, "GET",
                   f"/rest/v1/fortune_slots?id=eq.{latest['fortune']['id']}&select=status,body",
                   200, service, service)
    assert kept and kept[0]["status"] == "published", kept
    assert api("PUT", "/delivery", payload={"enabled": True}, jwt=token) == {"enabled": True, "resumeOn": None}

    # A user who stops before the initial fortune exists: nothing starts while stopped.
    early_id, early_token = make_user()
    assert api("PUT", "/delivery", payload={"enabled": False}, jwt=early_token) == stopped
    api("PUT", "/profile", payload=profile, jwt=early_token)
    api("PUT", "/llm-consent", payload={"version": consent["version"], "accepted": True}, jwt=early_token)
    upload = api("POST", "/avatars/uploads",
                 payload={"byteSize": len(avatar), "requestKey": "early-avatar"}, jwt=early_token)
    send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}",
         200, anon, early_token, data=avatar)
    api("POST", f"/avatars/uploads/{upload['uploadId']}/finish", jwt=early_token)
    me = api("GET", "/me", jwt=early_token)
    assert me["initialStatus"] == "paused", me
    assert api("PUT", "/delivery", payload={"enabled": True}, jwt=early_token) == waiting
    assert api("GET", "/fortunes/latest", jwt=early_token) == {"status": "stopped"}
    _, slots = send(base, "GET", f"/rest/v1/fortune_slots?user_id=eq.{early_id}&select=id",
                    200, service, service)
    assert slots == [], "no initial slot is reserved while stopped or waiting"

    # Resume day (simulated): the dispatcher's batch mode (the future Cron call) reserves and runs it.
    send(base, "PATCH", f"/rest/v1/user_delivery_states?user_id=eq.{early_id}", 204, service, service,
         {"resume_on": today.isoformat()})
    assert api("GET", "/me", jwt=early_token)["initialStatus"] == "processing"
    send(base, "POST", "/functions/v1/otuge-dispatch", 200, service, service, {})
    early_latest = api("GET", "/fortunes/latest", jwt=early_token)
    assert early_latest["status"] == "published", early_latest
    assert early_latest["fortune"]["publishDate"] == today.isoformat()
    assert api("GET", "/me", jwt=early_token)["initialStatus"] == "completed"

    print("OTUGE delivery smoke test passed")


if __name__ == "__main__":
    main()
