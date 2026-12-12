"""New avatar upload reservations per hour over HTTP (0012_avatar_upload_attempts.sql).

Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock. Synthetic users
(@example.test) and synthetic archives only. Earlier attempts are seeded and the hour is moved by
editing attempt timestamps in the local DB (the exact boundaries are covered by the pgTAP test).
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
import shlex
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import uuid
import zipfile

from avatar_gvrm_smoke import build_gvrm
from initial_flow_smoke import send
from schedule_smoke import psql

ATTEMPT_LIMIT = 20
ATTEMPT_ERROR = {"code": "avatar_attempt_limit"}
PENDING_ERROR = {"code": "avatar_upload_limit"}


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
        credentials = {"email": f"otuge-attempts-{uuid.uuid4()}@example.test", "password": str(uuid.uuid4())}
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service,
                       {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
        return user["id"], session["access_token"]

    def api(method, path, jwt, expected=200, payload=None):
        _, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, jwt, payload)
        return result

    def raw_reserve(jwt, key):
        request = Request(
            base + "/functions/v1/otuge-api/avatars/uploads",
            json.dumps({"byteSize": 1024, "requestKey": key}).encode(),
            {"apikey": anon, "Authorization": f"Bearer {jwt}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            response = urlopen(request, timeout=20)
        except HTTPError as error:
            response = error
        with response:
            return response.code, json.loads(response.read())

    def reserve(jwt, key, data=None, expected=200):
        size = len(data) if data is not None else 1024
        return api("POST", "/avatars/uploads", jwt, expected, {"byteSize": size, "requestKey": key})

    def upload_and_finish(jwt, upload, data, expected=200):
        send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}", 200, anon, jwt, data=data)
        return api("POST", f"/avatars/uploads/{upload['uploadId']}/finish", jwt, expected)

    def seed_attempts(user_id, count, minutes_ago=5):
        psql(f"INSERT INTO avatar_upload_attempts (user_id, created_at) "
             f"SELECT '{user_id}', now() - interval '{minutes_ago} minutes' FROM generate_series(1, {count})")

    def attempts(user_id):
        return int(psql(f"SELECT count(*) FROM avatar_upload_attempts WHERE user_id = '{user_id}'"))

    store = build_gvrm(zipfile.ZIP_STORED)
    deflate = build_gvrm(zipfile.ZIP_DEFLATED)
    broken = deflate[:-40]

    # 1. 19th and 20th reservations work (STORE registration, then a refused DEFLATE file); the 21st is
    #    refused with the new code; same-key retries are not counted; the registered avatar and the
    #    published fortune stay.
    owner, token = make_user()
    api("PUT", "/profile", token, payload={"occupation": "研究者", "about": "散歩が好き",
                                          "gender": "回答しない", "birthDate": "1990-01-01"})
    consent = api("GET", "/llm-consent", token)
    api("PUT", "/llm-consent", token, payload={"version": consent["version"], "accepted": True})
    seed_attempts(owner, ATTEMPT_LIMIT - 2)
    first = reserve(token, "store-19", store)
    assert upload_and_finish(token, first, store) == {"avatarId": first["uploadId"]}
    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest", token)
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest", token)
    assert latest["status"] == "published", api("GET", "/me", token)
    refused = reserve(token, "broken-20", broken)
    assert upload_and_finish(token, refused, broken, 422) == {
        "code": "invalid_input", "fieldErrors": {"file": "invalid_gvrm"}}
    assert attempts(owner) == ATTEMPT_LIMIT, "a released (422) reservation stays counted"
    assert reserve(token, "after-422", expected=429) == ATTEMPT_ERROR
    assert reserve(token, "after-422", expected=429) == ATTEMPT_ERROR
    assert reserve(token, "store-19", store) == first, "same-key retry still answers at the limit"
    assert attempts(owner) == ATTEMPT_LIMIT, "refusals and same-key retries are not counted"
    assert api("GET", "/me", token)["avatar"] == {"id": first["uploadId"]}
    assert api("GET", "/fortunes/latest", token) == latest

    # 2. Once the hour has passed, reservations work again: DEFLATE registration (#67 path).
    psql(f"UPDATE avatar_upload_attempts SET created_at = created_at - interval '61 minutes' "
         f"WHERE user_id = '{owner}'")
    later = reserve(token, "deflate-later", deflate)
    assert upload_and_finish(token, later, deflate) == {"avatarId": later["uploadId"]}
    assert api("GET", "/me", token)["avatar"] == {"id": later["uploadId"]}
    assert api("GET", "/fortunes/latest", token) == latest

    # 3. Concurrent new reservations with one attempt left: exactly one is accepted.
    racer, racer_token = make_user()
    seed_attempts(racer, ATTEMPT_LIMIT - 1)
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda n: raw_reserve(racer_token, f"race-{n}"), range(8)))
    accepted = [body for code, body in results if code == 200]
    refused_bodies = [body for code, body in results if code == 429]
    assert len(accepted) == 1 and len(refused_bodies) == 7, results
    assert all(body == ATTEMPT_ERROR for body in refused_bodies), refused_bodies
    assert attempts(racer) == ATTEMPT_LIMIT

    # 4. Together with the 2-unfinished limit: 2 unfinished answer avatar_upload_limit first.
    both, both_token = make_user()
    reserve(both_token, "p1")
    reserve(both_token, "p2")
    seed_attempts(both, ATTEMPT_LIMIT)
    assert reserve(both_token, "p3", expected=429) == PENDING_ERROR

    # 5. Users are independent.
    _, fresh_token = make_user()
    reserve(fresh_token, "fresh")

    # 6. Deleting the account deletes its records.
    send(base, "DELETE", f"/auth/v1/admin/users/{racer}", 200, service, service)
    assert attempts(racer) == 0

    print("avatar_attempt_limit_smoke: ok")


if __name__ == "__main__":
    main()
