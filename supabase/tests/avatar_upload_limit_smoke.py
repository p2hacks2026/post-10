"""Avatar upload reservation limit over HTTP (0009_avatar_upload_limit.sql).

Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock. Synthetic users
(@example.test) and synthetic archives only. Expiry (30 minutes) is covered by the pgTAP test with a
simulated clock; this test covers the API contract, concurrency and the STORE/DEFLATE paths.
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

LIMIT = 2
LIMIT_ERROR = {"code": "avatar_upload_limit"}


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
            "email": f"otuge-upload-limit-{uuid.uuid4()}@example.test",
            "password": str(uuid.uuid4()),
        }
        send(base, "POST", "/auth/v1/admin/users", 200, service, service, {**credentials, "email_confirm": True})
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
        return session["access_token"]

    def api(method, path, jwt, expected=200, payload=None):
        _, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, jwt, payload)
        return result

    def raw_reserve(jwt, key, size=1024):
        """Returns (status code, body) without asserting, for concurrent requests."""
        request = Request(
            base + "/functions/v1/otuge-api/avatars/uploads",
            json.dumps({"byteSize": size, "requestKey": key}).encode(),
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

    def prepare(jwt):
        api("PUT", "/profile", jwt, payload={"occupation": "研究者", "about": "散歩が好き",
                                             "gender": "回答しない", "birthDate": "1990-01-01"})
        consent = api("GET", "/llm-consent", jwt)
        api("PUT", "/llm-consent", jwt, payload={"version": consent["version"], "accepted": True})

    store = build_gvrm(zipfile.ZIP_STORED)
    deflate = build_gvrm(zipfile.ZIP_DEFLATED)
    broken = deflate[:-40]  # truncated DEFLATE archive: refused at finish as invalid_gvrm

    # 1. Boundary 0 → 1 → 2, then 429 with the stable code. Same-key retries are not counted twice.
    token = make_user()
    prepare(token)
    first = reserve(token, "first", store)
    assert reserve(token, "first", store) == first, "same-key retry must return the same reservation"
    second = reserve(token, "second", broken)
    assert second["uploadId"] != first["uploadId"]
    assert reserve(token, "third", expected=429) == LIMIT_ERROR
    assert reserve(token, "first", store) == first, "same-key retry still works at the limit"
    assert reserve(token, "second", broken) == second

    # 2. Auth, ownership and the 50 MiB limit are checked as before (input errors before the limit).
    api("POST", "/avatars/uploads", None, 401, {"byteSize": 1024, "requestKey": "no-auth"})
    too_big = api("POST", "/avatars/uploads", token, 422,
                  {"byteSize": 50 * 1024 * 1024 + 1, "requestKey": "too-big"})
    assert too_big == {"code": "invalid_input", "fieldErrors": {"byteSize": "out_of_range"}}, too_big

    # 3. A refused file (invalid GVRM) frees its place at once; its retry gets a new reservation.
    assert upload_and_finish(token, second, broken, 422) == {
        "code": "invalid_input", "fieldErrors": {"file": "invalid_gvrm"}}
    retried = reserve(token, "second-retry", deflate)
    assert upload_and_finish(token, retried, deflate) == {"avatarId": retried["uploadId"]}, "DEFLATE registers"
    # The released upload cannot be finished any more.
    api("POST", f"/avatars/uploads/{second['uploadId']}/finish", token, 404)

    # 4. After a successful finish the place is free: STORE registration with the first reservation.
    assert upload_and_finish(token, first, store) == {"avatarId": first["uploadId"]}, "STORE registers"
    assert api("GET", "/me", token)["avatar"] == {"id": first["uploadId"]}
    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest", token)
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest", token)
    assert latest["status"] == "published", api("GET", "/me", token)

    # 5. Ready avatars never count: two new unfinished reservations fit, a third does not, and the
    #    registered avatar and the published fortune stay as they are.
    for n in range(LIMIT):
        reserve(token, f"after-ready-{n}")
    assert reserve(token, "after-ready-over", expected=429) == LIMIT_ERROR
    assert api("GET", "/me", token)["avatar"] == {"id": first["uploadId"]}
    assert api("GET", "/fortunes/latest", token) == latest
    # A same-key retry of the registered avatar still returns it.
    assert reserve(token, "first", store) == first

    # 6. Concurrent reservations with different keys: exactly LIMIT are accepted, the rest get 429.
    racer = make_user()
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda n: raw_reserve(racer, f"race-{n}"), range(8)))
    accepted = [body for code, body in results if code == 200]
    refused = [body for code, body in results if code == 429]
    assert len(accepted) == LIMIT and len(refused) == 8 - LIMIT, results
    assert all(body == LIMIT_ERROR for body in refused), refused
    assert len({body["uploadId"] for body in accepted}) == LIMIT

    # 7. Concurrent retries with one key converge on one reservation and use one place.
    same = make_user()
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: raw_reserve(same, "same-key"), range(6)))
    assert {code for code, _ in results} == {200}, results
    assert len({body["uploadId"] for _, body in results}) == 1, results
    assert reserve(same, "other-key")["uploadId"] != results[0][1]["uploadId"]
    assert reserve(same, "one-too-many", expected=429) == LIMIT_ERROR

    # 8. Users are independent: the limited users do not affect a new one.
    fresh = make_user()
    for n in range(LIMIT):
        reserve(fresh, f"fresh-{n}")
    assert reserve(fresh, "fresh-over", expected=429) == LIMIT_ERROR

    print("avatar_upload_limit_smoke: ok")


if __name__ == "__main__":
    main()
