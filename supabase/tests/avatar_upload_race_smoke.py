"""Reservation expiry vs Storage upload and finish, over HTTP (0009_avatar_upload_limit.sql).

Run from the repo root against a local Supabase stack. Synthetic users (@example.test) only.
Expiry is simulated by moving a reservation's created_at back 31 minutes (local DB only). The
Cron step is reproduced as otuge-dispatch does it: collect_fortune_garbage, then
list_safe_storage_deletions → Storage removal → ack_storage_deletions.

Case B adds a test-only trigger on storage.objects that holds Storage's commit transaction open
after its insert-policy check, and drops it afterwards.
"""

from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
import shlex
import subprocess
import threading
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import uuid

from initial_flow_smoke import build_synthetic_minimal_gvrm, send
from schedule_smoke import psql


def main():
    status = json.loads(subprocess.check_output(
        [*shlex.split(os.environ.get("OTUGE_SUPABASE_CLI", "npx supabase")),
         "status", "--output-format", "json"], text=True
    ))
    base = status["API_URL"]
    parsed = urlparse(base)
    assert parsed.hostname in ("127.0.0.1", "localhost")
    service = status["SERVICE_ROLE_KEY"]
    anon = status["ANON_KEY"]
    user_ids = []

    def make_user():
        credentials = {"email": f"otuge-upload-race-{uuid.uuid4()}@example.test", "password": str(uuid.uuid4())}
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
        user_ids.append(user["id"])
        return user["id"], session["access_token"]

    def raw(method, path, token, body=None, content_type="application/json"):
        headers = {"apikey": anon, "Authorization": f"Bearer {token}", "Content-Type": content_type}
        try:
            response = urlopen(Request(base + path, body, headers, method=method), timeout=60)
        except HTTPError as error:
            response = error
        with response:
            text = response.read().decode()
            return response.code, (json.loads(text) if text.startswith("{") else text)

    def reserve(token, key, size):
        code, body = raw("POST", "/functions/v1/otuge-api/avatars/uploads", token,
                         json.dumps({"byteSize": size, "requestKey": key}).encode())
        assert code == 200, (code, body)
        return body

    def expire(upload):
        psql(f"UPDATE avatar_versions SET created_at = now() - interval '31 minutes' "
             f"WHERE id = '{upload['uploadId']}'")

    def cron_like_cleanup(gc_now="now()"):
        psql(f"SELECT collect_fortune_garbage(1000, {gc_now})")
        rows = json.loads(psql("SELECT coalesce(json_agg(r), '[]') FROM list_safe_storage_deletions(1000) r"))
        keys = [row["object_key"] for row in rows if row["bucket_id"] == "avatars"]
        if keys:
            code, _ = raw("DELETE", "/storage/v1/object/avatars", service, json.dumps({"prefixes": keys}).encode())
            assert code == 200, code
        if rows:
            psql(f"SELECT ack_storage_deletions(ARRAY[{','.join(str(row['id']) for row in rows)}]::bigint[])")
        return keys

    def state(key):
        return tuple(int(psql(sql)) for sql in (
            f"SELECT count(*) FROM avatar_versions WHERE object_key = '{key}'",
            f"SELECT count(*) FROM storage.objects WHERE bucket_id = 'avatars' AND name = '{key}'",
            f"SELECT count(*) FROM otuge_storage_deletions WHERE object_key = '{key}'",
        ))  # (reservation row, Storage object, queued)

    # Case A: upload started → 30 minutes → another key releases the reservation → Cron processes the
    # queue → the old upload completes. Storage checks the insert policy again at commit: refused.
    size = 4 * 1024 * 1024
    _, token = make_user()
    old = reserve(token, "old", size)
    expire(old)
    conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=60)
    conn.putrequest("POST", f"/storage/v1/object/avatars/{old['objectKey']}")
    for name, value in {"apikey": anon, "Authorization": f"Bearer {token}",
                        "Content-Type": "application/octet-stream", "Content-Length": str(size)}.items():
        conn.putheader(name, value)
    conn.endheaders()
    conn.send(b"\0" * (size // 2))
    time.sleep(1)
    reserve(token, "new", 1024)
    assert state(old["objectKey"])[0] == 0, "the expired reservation must be released"
    cron_like_cleanup()
    conn.send(b"\0" * (size - size // 2))
    response = conn.getresponse()
    response.read()
    conn.close()
    assert response.status >= 400, f"upload after release must be refused, got {response.status}"
    assert state(old["objectKey"]) == (0, 0, 0), state(old["objectKey"])

    # Case B: Storage's commit transaction has passed its policy check (row still there) when the
    # reservation is released and the queue is processed. Storage's per-object lock makes the removal
    # wait for the commit, so the file is removed and nothing remains.
    _, token = make_user()
    held = reserve(token, "held", 1024)
    expire(held)
    psql(f"""
      CREATE OR REPLACE FUNCTION public.otuge_test_hold_upload() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.name = '{held['objectKey']}' THEN PERFORM pg_sleep(3); END IF; RETURN NEW; END $$;
      CREATE TRIGGER otuge_test_hold_upload AFTER INSERT ON storage.objects
        FOR EACH ROW EXECUTE FUNCTION public.otuge_test_hold_upload();
    """)
    result = {}
    try:
        uploader = threading.Thread(target=lambda: result.setdefault("upload", raw(
            "POST", f"/storage/v1/object/avatars/{held['objectKey']}", token, b"\1" * 1024,
            "application/octet-stream")))
        uploader.start()
        time.sleep(4.0)  # the permission probe (rolled back) took ~3 s; now inside the commit transaction
        reserve(token, "after-held", 1024)
        cron_like_cleanup()
        uploader.join()
    finally:
        psql("DROP TRIGGER IF EXISTS otuge_test_hold_upload ON storage.objects; "
             "DROP FUNCTION IF EXISTS public.otuge_test_hold_upload();")
    upload_code = result["upload"][0]
    final = state(held["objectKey"])
    if final[1]:
        # Not expected with the local Storage: if the commit won after the removal, the safety net
        # must queue the object within the next collection run after 1 hour.
        cron_like_cleanup("now() + interval '61 minutes'")
        final = state(held["objectKey"])
    assert final == (0, 0, 0), (upload_code, final)
    print(f"case B: upload {upload_code}, nothing left")

    # Finish vs expiry at the same time: either the avatar is registered and kept, or the reservation
    # is released and finishing it is 404. Never a ready avatar whose file is queued.
    avatar = build_synthetic_minimal_gvrm()
    outcomes = {"finished": 0, "released": 0}
    # The finish takes the validation lease first (0013), and a reservation being validated is not
    # released on expiry, so the release wins only if it takes the lock before the claim. delay None
    # sends the other reservation first (the release surely wins); the others race it with the finish
    # (either outcome, same invariants); with 3 s the finish surely wins.
    for n, delay in enumerate((None, 0, 0, 0.2, 0.5, 3.0)):
        _, token = make_user()
        upload = reserve(token, f"race-{n}", len(avatar))
        send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}", 200, anon, token,
             data=avatar)
        expire(upload)
        if delay is None:
            reserve(token, f"race-{n}-other", 1024)
            delay = 0
        with ThreadPoolExecutor(max_workers=2) as pool:
            finish = pool.submit(raw, "POST", f"/functions/v1/otuge-api/avatars/uploads/{upload['uploadId']}/finish",
                                 token)
            other = pool.submit(lambda: (time.sleep(delay), reserve(token, f"race-{n}-other", 1024)))
            (finish_code, finish_body), _ = finish.result(), other.result()
        row = psql(f"SELECT coalesce(status, '') FROM avatar_versions WHERE id = '{upload['uploadId']}'")
        cron_like_cleanup()
        if finish_code == 200:
            assert finish_body == {"avatarId": upload["uploadId"]}, finish_body
            assert row == "ready", row
            assert state(upload["objectKey"]) == (1, 1, 0), "a registered avatar's file must stay"
            code, me = raw("GET", "/functions/v1/otuge-api/me", token)
            assert code == 200 and me["avatar"] == {"id": upload["uploadId"]}, me
            outcomes["finished"] += 1
        else:
            assert finish_code == 404 and finish_body == {"code": "not_found"}, (finish_code, finish_body)
            assert row == "", row
            assert state(upload["objectKey"]) == (0, 0, 0), state(upload["objectKey"])
            outcomes["released"] += 1
    print(f"finish vs expiry: {outcomes}")
    assert outcomes["finished"] >= 1 and outcomes["released"] >= 1, outcomes

    # Nothing of these users is left in Storage without a row (after the 1-hour safety net as well).
    cron_like_cleanup("now() + interval '61 minutes'")
    ids = ",".join(f"'{user_id}'" for user_id in user_ids)
    stray = psql(f"""
      SELECT count(*) FROM storage.objects o
      WHERE o.bucket_id = 'avatars' AND split_part(o.name, '/', 1) IN ({ids})
        AND NOT EXISTS (SELECT 1 FROM avatar_versions av WHERE av.object_key = o.name)
    """)
    assert stray == "0", f"{stray} unreferenced avatar objects left"

    print("avatar_upload_race_smoke: ok")


if __name__ == "__main__":
    main()
