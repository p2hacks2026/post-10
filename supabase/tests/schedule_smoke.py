"""Daily schedule over HTTP (T017/T018): otuge-dispatch batch mode as Cron calls it.

Run from the repo root against a local Supabase stack served by backend-ci.sh (OTUGE_LLM_MODE=mock,
OTUGE_DISPATCH_TEST_CLOCK=1). Uses synthetic users (@example.test) only.

* A registered user's initial fortune is published today (real clock).
* An initial slot whose immediate dispatch never arrived is picked up by a dispatch without userId.
* With the simulated clock: tomorrow's daily slot is reserved, generation starts at its window
  (twice in parallel -> one run), and it is published exactly at its time (twice in parallel -> once).
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time
from urllib.parse import urlparse
import uuid
from zoneinfo import ZoneInfo

from initial_flow_smoke import build_synthetic_minimal_gvrm, send

ROOT = Path(__file__).resolve().parents[2]
JST = ZoneInfo("Asia/Tokyo")
CONSENT_VERSION = "2026-12-12.v2"  # 0006: fixed in config.ts


def db_container():
    config = (ROOT / "supabase" / "config.toml").read_text(encoding="utf-8")
    project_id = re.search(r'^project_id = "([^"]+)"', config, re.M).group(1)
    return f"supabase_db_{project_id}"


def psql(sql):
    cmd = ["docker", "exec", "-i", db_container(), "psql", "-U", "postgres", "-d", "postgres",
           "-v", "ON_ERROR_STOP=1", "-q", "-At", "-c", sql]
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout.strip()


def iso(moment):
    return moment.isoformat()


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
            "email": f"otuge-schedule-{uuid.uuid4()}@example.test",
            "password": str(uuid.uuid4()),
        }
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password",
                          200, anon, payload=credentials)
        return user["id"], session["access_token"]

    def api(method, path, expected=200, payload=None, jwt=None):
        _, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, jwt, payload)
        return result

    def dispatch(payload, expected=200):
        _, result = send(base, "POST", "/functions/v1/otuge-dispatch", expected, service, service, payload)
        return result

    def rows(path):
        _, result = send(base, "GET", "/rest/v1/" + path, 200, service, service)
        return result

    def daily_slot(user_id):
        found = rows(f"fortune_slots?user_id=eq.{user_id}&slot_kind=eq.daily"
                     "&select=id,status,scheduled_generate_at,scheduled_publish_at,publish_date,"
                     "target_date,published_at,body,generation&order=publish_date.desc")
        return found[0] if found else None

    # --- Owner: register through the API; the initial fortune is published today (real clock).
    owner_id, token = make_user()
    api("PUT", "/profile", payload={"occupation": "研究者", "about": "散歩が好き",
                                     "gender": "その他", "birthDate": "1990-01-01"}, jwt=token)
    consent = api("GET", "/llm-consent", jwt=token)
    api("PUT", "/llm-consent", payload={"version": consent["version"], "accepted": True}, jwt=token)
    avatar = build_synthetic_minimal_gvrm()
    upload = api("POST", "/avatars/uploads",
                 payload={"byteSize": len(avatar), "requestKey": "schedule-avatar"}, jwt=token)
    send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}",
         200, anon, token, data=avatar)
    api("POST", f"/avatars/uploads/{upload['uploadId']}/finish", jwt=token)
    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest", jwt=token)
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest", jwt=token)
    assert latest["status"] == "published", latest
    initial_id = latest["fortune"]["id"]
    today = datetime.fromisoformat(latest["fortune"]["publishDate"]).date()
    tomorrow = today + timedelta(days=1)
    assert daily_slot(owner_id) is None, "no daily slot on the initial success day"

    # --- Stranded initial slot: reserved without the immediate dispatch (e.g. it never arrived).
    stranded_id, stranded_token = make_user()
    avatar_id = str(uuid.uuid4())
    psql(f"""
        INSERT INTO avatar_versions (id, user_id, object_key, byte_size, status, registered_at)
        VALUES ('{avatar_id}', '{stranded_id}', '{stranded_id}/stranded.gvrm', 12, 'ready', now());
        UPDATE profiles SET occupation = '架空の職業', about = '架空の紹介', gender = '回答しない',
          birth_date = '1990-01-01', active_avatar_version_id = '{avatar_id}' WHERE user_id = '{stranded_id}';
        INSERT INTO llm_consents (user_id, notice_version, allowed_fields_version, allowed_fields)
        VALUES ('{stranded_id}', '{CONSENT_VERSION}', '{CONSENT_VERSION}',
                ARRAY['occupation', 'about', 'gender', 'age']);
        SELECT reserve_initial_fortune_slot('{stranded_id}', '{CONSENT_VERSION}', '{CONSENT_VERSION}');
    """)
    assert rows(f"fortune_slots?user_id=eq.{stranded_id}&select=status") == [{"status": "scheduled"}]
    result = dispatch({})
    assert result["errors"] == 0 and "daily" in result, result
    stranded = api("GET", "/fortunes/latest", jwt=stranded_token)
    assert stranded["status"] == "published", stranded

    # --- The simulated clock is validated.
    dispatch({"now": "not-a-time"}, 422)

    # --- Tomorrow 00:05 JST: the daily slot is reserved once.
    midnight = datetime.combine(tomorrow, datetime.min.time(), JST)
    result = dispatch({"now": iso(midnight + timedelta(minutes=5))})
    assert result["errors"] == 0, result
    slot = daily_slot(owner_id)
    assert slot and slot["status"] == "scheduled", slot
    assert slot["publish_date"] == tomorrow.isoformat(), slot
    assert slot["target_date"] == (tomorrow + timedelta(days=1)).isoformat(), slot
    publish_at = datetime.fromisoformat(slot["scheduled_publish_at"]).astimezone(JST)
    generate_at = datetime.fromisoformat(slot["scheduled_generate_at"]).astimezone(JST)
    assert publish_at.date() == tomorrow and 8 <= publish_at.hour < 22, publish_at
    assert publish_at.minute % 5 == 0, publish_at
    assert publish_at - generate_at == timedelta(minutes=45), (generate_at, publish_at)
    dispatch({"now": iso(midnight + timedelta(minutes=6))})
    assert len(rows(f"fortune_slots?user_id=eq.{owner_id}&slot_kind=eq.daily&select=id")) == 1

    # --- One second before the start window: nothing starts.
    dispatch({"now": iso(generate_at - timedelta(seconds=1))})
    assert daily_slot(owner_id)["status"] == "scheduled"

    # --- Start window, two Cron calls at once: exactly one run, body ready, not yet published.
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(dispatch, [{"now": iso(generate_at)}] * 2))
    assert all(r["errors"] == 0 for r in results), results
    slot = daily_slot(owner_id)
    assert slot["status"] == "ready" and slot["body"], slot
    inputs = rows(f"fortune_generation_inputs?fortune_slot_id=eq.{slot['id']}&select=run_token,profile_snapshot")
    assert len(inputs) == 1 and inputs[0]["profile_snapshot"] is None, inputs

    # --- Just before the publish time: still ready, the initial result is still the latest.
    dispatch({"now": iso(publish_at - timedelta(seconds=1))})
    assert daily_slot(owner_id)["status"] == "ready"
    state = rows(f"user_delivery_states?user_id=eq.{owner_id}&select=latest_fortune_slot_id")[0]
    assert state["latest_fortune_slot_id"] == initial_id, state

    # --- Publish time, two Cron calls at once: published once, at the scheduled time.
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(dispatch, [{"now": iso(publish_at)}] * 2))
    assert all(r["errors"] == 0 for r in results), results
    slot = daily_slot(owner_id)
    assert slot["status"] == "published", slot
    assert datetime.fromisoformat(slot["published_at"]) == publish_at, slot
    state = rows(f"user_delivery_states?user_id=eq.{owner_id}&select=latest_fortune_slot_id")[0]
    assert state["latest_fortune_slot_id"] == slot["id"], state
    published = rows(f"fortune_slots?user_id=eq.{owner_id}&status=eq.published&select=id")
    assert published == [{"id": slot["id"]}], "the replaced initial result is collected"
    # The active avatar is kept (still in use).
    assert rows(f"avatar_versions?user_id=eq.{owner_id}&select=status") == [{"status": "ready"}]

    # --- 22:00 of the publish day: nothing more happens for the owner (already published).
    dispatch({"now": iso(datetime.combine(tomorrow, datetime.min.time(), JST) + timedelta(hours=22))})
    assert daily_slot(owner_id)["status"] == "published"

    print("OTUGE schedule smoke test passed")


if __name__ == "__main__":
    main()
