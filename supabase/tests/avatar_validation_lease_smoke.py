"""One GVRM validation at a time per upload, over HTTP (0013_avatar_validation_lease.sql).

Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock. Synthetic users
(@example.test) and synthetic archives only. Local stack only: the Storage outage pauses the local
Storage container for a few seconds, and the killed-worker case writes a lease row directly.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import uuid
import zipfile

from avatar_gvrm_smoke import build_gvrm, edge_runtime_logs, patch_entry
from initial_flow_smoke import send
from schedule_smoke import psql

ROOT = Path(__file__).resolve().parents[2]
MiB = 1024 * 1024
IN_PROGRESS = {"code": "avatar_validation_in_progress"}


def storage_container():
    config = (ROOT / "supabase" / "config.toml").read_text(encoding="utf-8")
    project_id = re.search(r'^project_id = "([^"]+)"', config, re.M).group(1)
    return f"supabase_storage_{project_id}"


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
        credentials = {"email": f"otuge-lease-{uuid.uuid4()}@example.test", "password": str(uuid.uuid4())}
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
        return user["id"], session["access_token"]

    def reserve_and_upload(jwt, key, data):
        _, upload = send(base, "POST", "/functions/v1/otuge-api/avatars/uploads", 200, anon, jwt,
                         {"byteSize": len(data), "requestKey": key})
        send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}", 200, anon, jwt, data=data)
        return upload

    def finish(jwt, upload_id):
        request = Request(f"{base}/functions/v1/otuge-api/avatars/uploads/{upload_id}/finish", b"",
                          {"apikey": anon, "Authorization": f"Bearer {jwt}"}, method="POST")
        try:
            response = urlopen(request, timeout=120)
        except HTTPError as error:
            response = error
        with response:
            text = response.read().decode()
            return response.code, (json.loads(text) if text.startswith("{") else text)

    def count_logs(pattern):
        return edge_runtime_logs().count(pattern)

    # A heavy DEFLATE archive (about 1 MB compressed, 150 MiB inflated): without the lease, 8 parallel
    # finishes of it exceeded the worker CPU limit locally and all failed with 500.
    heavy = build_gvrm(zipfile.ZIP_DEFLATED, ply_body=150 * MiB + 4321)

    # 1. Same upload, 8 simultaneous finishes: one validation, one registration, the rest wait (409) or
    #    see the finished registration (200). Never a 500.
    owner, token = make_user()
    upload = reserve_and_upload(token, "heavy", heavy)
    marker = f"bytes={len(heavy)} "
    before = count_logs(marker)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: finish(token, upload["uploadId"]), range(8)))
    codes = sorted(code for code, _ in results)
    assert set(codes) <= {200, 409}, results
    assert codes.count(200) >= 1 and codes.count(409) >= 1, codes
    assert all(body == {"avatarId": upload["uploadId"]} for code, body in results if code == 200), results
    assert all(body == IN_PROGRESS for code, body in results if code == 409), results
    deadline = time.monotonic() + 10
    while count_logs(marker) - before < 1 and time.monotonic() < deadline:
        time.sleep(0.5)
    time.sleep(1)
    assert count_logs(marker) - before == 1, "the heavy archive must be validated exactly once"
    print(f"8 parallel finishes: {codes}, 1 validation")

    # 2. Re-sent finish after success: same answer, no validation.
    assert finish(token, upload["uploadId"]) == (200, {"avatarId": upload["uploadId"]})
    time.sleep(1)
    assert count_logs(marker) - before == 1, "a re-sent finish must not validate again"

    # 3. Same with a refused heavy file: one validation, one 422, the others 409 or 404 (released).
    bad = patch_entry(heavy, "data.json", crc_xor=1)
    refused = reserve_and_upload(token, "heavy-bad", bad)
    rejected_marker = "gvrm_validation_rejected:crc_mismatch:data.json"
    before_rejected = count_logs(rejected_marker)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: finish(token, refused["uploadId"]), range(8)))
    codes = sorted(code for code, _ in results)
    assert codes.count(422) == 1 and set(codes) <= {404, 409, 422}, results
    time.sleep(1)
    assert count_logs(rejected_marker) - before_rejected == 1, "the refused archive must be validated once"
    assert finish(token, refused["uploadId"]) == (404, {"code": "not_found"})
    assert finish(token, upload["uploadId"])[0] == 200, "the registered avatar is unaffected"

    # 4. Storage outage during validation: 503, the lease is given back, and the next finish validates
    #    at once after Storage is back (no 409 wait).
    small = build_gvrm(zipfile.ZIP_STORED)
    outage = reserve_and_upload(token, "outage", small)
    subprocess.run(["docker", "pause", storage_container()], check=True, capture_output=True)
    try:
        code, body = finish(token, outage["uploadId"])
    finally:
        subprocess.run(["docker", "unpause", storage_container()], check=True, capture_output=True)
    assert (code, body) == (503, {"code": "service_unavailable"}), (code, body)
    assert psql(f"SELECT count(*) FROM avatar_validation_leases WHERE upload_id = '{outage['uploadId']}'") == "0"
    assert finish(token, outage["uploadId"]) == (200, {"avatarId": outage["uploadId"]})

    # 5. A worker killed during validation leaves its lease: finish answers 409 until it expires, then
    #    validates and registers.
    crashed = reserve_and_upload(token, "crashed", small)
    psql(f"INSERT INTO avatar_validation_leases (upload_id, user_id, token, expires_at, claimed_at) "
         f"VALUES ('{crashed['uploadId']}', '{owner}', gen_random_uuid(), now() + interval '150 seconds', now())")
    assert finish(token, crashed["uploadId"]) == (409, IN_PROGRESS)
    psql(f"UPDATE avatar_validation_leases SET expires_at = now() - interval '1 second' "
         f"WHERE upload_id = '{crashed['uploadId']}'")
    assert finish(token, crashed["uploadId"]) == (200, {"avatarId": crashed["uploadId"]})

    # 6. Another user's finish never waits for this user's lease.
    blocked = reserve_and_upload(token, "blocked", small)
    psql(f"INSERT INTO avatar_validation_leases (upload_id, user_id, token, expires_at, claimed_at) "
         f"VALUES ('{blocked['uploadId']}', '{owner}', gen_random_uuid(), now() + interval '150 seconds', now())")
    _, other = make_user()
    mine = reserve_and_upload(other, "other", small)
    assert finish(other, mine["uploadId"]) == (200, {"avatarId": mine["uploadId"]})
    assert finish(other, blocked["uploadId"]) == (404, {"code": "not_found"}), "never another user's upload"

    print("avatar_validation_lease_smoke: ok")


if __name__ == "__main__":
    main()
