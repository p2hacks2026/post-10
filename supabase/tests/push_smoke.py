"""Web Push subscription API and developer test send over HTTP (Issue #9, Phase 1).

Run from the repo root against a local Supabase stack started by backend-ci.sh (serve). serve runs the
functions with OTUGE_PUSH_MODE=mock, a throwaway VAPID key pair and internal tokens generated for the
run, OTUGE_PUSH_LIVE_USER_IDS set to the four fixed users below and OTUGE_PUSH_TEST_USER_IDS set to
USER_A only. In mock mode the sender encrypts and signs every message but never opens a connection: no
Apple, Google or Mozilla server is contacted.

Synthetic users (@example.test) and fixture browser keys only (public P-256 points whose private keys
were discarded; nothing here can decrypt a message).
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shlex
import subprocess
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen
import uuid

from avatar_gvrm_smoke import edge_runtime_logs
from initial_flow_smoke import send

# Must match backend-ci.sh (serve).
USER_A = "0e5c0000-0000-4000-8000-00000000a001"  # normal + test notifications
USER_B = "0e5c0000-0000-4000-8000-00000000a002"  # normal notifications only
USER_E = "0e5c0000-0000-4000-8000-00000000a003"  # normal only: invalid input and rate limit
USER_F = "0e5c0000-0000-4000-8000-00000000a004"  # normal only: device limit and concurrency

FIXTURE_KEYS = [
    "BN_7vozkgCNR0tcUtPMy0Xlat6-cCyBvYUEbCBIyqbym8yHtWSF3HROJ-opNtRtKdVvddlZg2Fy1g0FUf89vnQE",
    "BK1bMNS3P6GL_ACbh7uX-Z_qVGfgKpELueaVP-NOnmQt2_-6n9r6zFKRF77QyHb89VeYRP2SY3DlWKEGDi5y-rk",
    "BAsV8z-7tkjoeYcrRgksUlDFcTGLIi_oFN7uG3qTywLhuEl03z2wkopnKvu2FyFauQPjM8etyyycJ6ZcKxOiy3Y",
]
AUTH = ["c21va2UtYXV0aC0wMDAwMQ", "c21va2UtYXV0aC0wMDAwMg", "c21va2UtYXV0aC0wMDAwMw"]


def raw(base, method, path, headers=None, body=None):
    request = Request(base + path, body, headers or {}, method=method)
    try:
        response = urlopen(request, timeout=20)
    except HTTPError as error:
        response = error
    with response:
        return response.code, response.headers, response.read()


def read_env_file(path):
    values = {}
    for line in Path(path).read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            key, value = line.split("=", 1)
            values[key] = value
    return values


def main():
    status = json.loads(subprocess.check_output(
        [*shlex.split(os.environ.get("OTUGE_SUPABASE_CLI", "npx supabase")),
         "status", "--output-format", "json"], text=True
    ))
    base = status["API_URL"]
    assert urlparse(base).hostname in ("127.0.0.1", "localhost")
    service = status["SERVICE_ROLE_KEY"]
    anon = status["ANON_KEY"]
    env = read_env_file(os.environ["OTUGE_CI_FUNCTIONS_ENV"])
    assert env.get("OTUGE_PUSH_MODE") == "mock", "push smoke needs OTUGE_PUSH_MODE=mock"
    vapid_public = env["OTUGE_VAPID_PUBLIC_KEY"]
    vapid_private = env["OTUGE_VAPID_PRIVATE_KEY"]
    test_token = env["OTUGE_INTERNAL_PUSH_TEST_TOKEN"]
    dispatch_token = env["OTUGE_INTERNAL_DISPATCH_TOKEN"]
    assert test_token != dispatch_token

    def make_user(user_id=None):
        if user_id:
            # Fixed ids so the allow-lists can name them; remove leftovers of earlier local runs.
            code, _, _ = raw(base, "DELETE", f"/auth/v1/admin/users/{user_id}",
                             {"apikey": service, "Authorization": f"Bearer {service}"})
            assert code in (200, 404), code
        credentials = {"email": f"otuge-push-{uuid.uuid4()}@example.test", "password": str(uuid.uuid4())}
        payload = {**credentials, "email_confirm": True, **({"id": user_id} if user_id else {})}
        _, user = send(base, "POST", "/auth/v1/admin/users", 200, service, service, payload)
        assert user_id is None or user["id"] == user_id, user["id"]
        _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
        return user["id"], session["access_token"]

    responses = []

    def api(method, path, expected=200, payload=None, jwt=None, with_headers=False):
        headers, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, jwt, payload)
        assert headers.get("Cache-Control") == "private, no-store", path
        responses.append(json.dumps(result))
        return (headers, result) if with_headers else result

    def push_test(expected, payload, token=None):
        _, result = send(base, "POST", "/functions/v1/otuge-push-test", expected, anon,
                         test_token if token is None else token, payload)
        responses.append(json.dumps(result))
        return result

    def subscription(i, endpoint=None):
        return {
            "endpoint": endpoint or f"https://fcm.googleapis.com/fcm/send/otuge-smoke-{uuid.uuid4()}",
            "expirationTime": None,
            "keys": {"p256dh": FIXTURE_KEYS[i % 3], "auth": AUTH[i % 3]},
        }

    def rows_of(user_id):
        _, rows = send(base, "GET", f"/rest/v1/push_subscriptions?user_id=eq.{user_id}"
                       "&select=id,updated_at&order=updated_at.asc", 200, service, service)
        return rows

    a_id, a_token = make_user(USER_A)
    b_id, b_token = make_user(USER_B)
    e_id, e_token = make_user(USER_E)
    f_id, f_token = make_user(USER_F)
    c_id, c_token = make_user()

    # 1. Authentication: every push route needs a valid user JWT.
    for method, path in (("GET", "/push/config"), ("POST", "/push/subscriptions"),
                         ("POST", "/push/subscriptions/status"),
                         ("DELETE", f"/push/subscriptions/{uuid.uuid4()}")):
        send(base, method, "/functions/v1/otuge-api" + path, 401, anon, None, {} if method == "POST" else None)
        send(base, method, "/functions/v1/otuge-api" + path, 401, anon, anon, {} if method == "POST" else None)

    # 2. CORS preflight for DELETE (and the other push routes).
    for path in (f"/push/subscriptions/{uuid.uuid4()}", "/push/subscriptions", "/push/config"):
        code, headers, _ = raw(base, "OPTIONS", "/functions/v1/otuge-api" + path, {
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "DELETE",
            "Access-Control-Request-Headers": "authorization, content-type, apikey",
        })
        assert code == 200, (path, code)
        methods = headers.get("Access-Control-Allow-Methods", "")
        assert "DELETE" in methods and "POST" in methods, methods
        assert "authorization" in headers.get("Access-Control-Allow-Headers", ""), headers
        assert headers.get("Access-Control-Allow-Origin"), headers

    # 3. Config: the public key only, and only for users allowed normal notifications.
    config = api("GET", "/push/config", jwt=a_token)
    assert config == {"available": True, "publicKey": vapid_public}, config
    assert api("GET", "/push/config", jwt=b_token) == config
    assert api("GET", "/push/config", jwt=c_token) == {"available": False, "publicKey": None}
    api("POST", "/push/config", 405, {}, jwt=a_token)

    # 4. Register: idempotent per endpoint, several devices per user.
    phone = subscription(0, f"https://web.push.apple.com/otuge-smoke-{uuid.uuid4()}")
    tablet = subscription(1)
    first = api("POST", "/push/subscriptions", payload=phone, jwt=a_token)
    assert first["enabled"] is True and uuid.UUID(first["subscriptionId"]), first
    assert api("POST", "/push/subscriptions", payload=phone, jwt=a_token) == first
    padded = {**phone, "keys": {"p256dh": phone["keys"]["p256dh"] + "=", "auth": phone["keys"]["auth"] + "=="}}
    assert api("POST", "/push/subscriptions", payload=padded, jwt=a_token) == first
    second = api("POST", "/push/subscriptions", payload=tablet, jwt=a_token)
    assert second["subscriptionId"] != first["subscriptionId"]
    assert len(rows_of(a_id)) == 2, "re-registration never adds or drops rows"
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=a_token) == first
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": tablet["endpoint"]}, jwt=a_token) == second

    # 5. Other users: no takeover, no visibility, no deletion.
    assert api("POST", "/push/subscriptions", 409, phone, jwt=b_token) == {"code": "push_subscription_conflict"}
    none = {"subscriptionId": None, "enabled": False}
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=b_token) == none
    assert api("DELETE", f"/push/subscriptions/{first['subscriptionId']}", jwt=b_token) == {"enabled": False}
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=a_token) == first
    # A user outside OTUGE_PUSH_LIVE_USER_IDS cannot register, but status/delete still answer.
    assert api("POST", "/push/subscriptions", 409, subscription(2), jwt=c_token) == {"code": "push_unavailable"}
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=c_token) == none

    # 6. Invalid input never reaches the DB (user E: these 9 requests count toward the rate limit).
    e_device = subscription(1)
    bad_bodies = [
        ({**e_device, "endpoint": "http://fcm.googleapis.com/fcm/send/x"}, {"endpoint": "unsupported_push_service"}),
        ({**e_device, "endpoint": "https://127.0.0.1/fcm/send/x"}, {"endpoint": "unsupported_push_service"}),
        ({**e_device, "endpoint": "https://kong:8000/rest/v1/"}, {"endpoint": "unsupported_push_service"}),
        ({**e_device, "endpoint": "https://fcm.googleapis.com.evil.example/x"}, {"endpoint": "unsupported_push_service"}),
        ({**e_device, "keys": {"p256dh": "B" + "A" * 86, "auth": AUTH[1]}}, {"keys.p256dh": "invalid"}),
        ({**e_device, "keys": {"p256dh": FIXTURE_KEYS[1], "auth": "short"}}, {"keys.auth": "invalid"}),
        ({**e_device, "expirationTime": "tomorrow"}, {"expirationTime": "invalid"}),
        ({"endpoint": e_device["endpoint"]}, {"keys": "required"}),
        ({**e_device, "padding": "x" * 5000}, {"body": "too_large"}),
    ]
    for body, field_errors in bad_bodies:
        assert api("POST", "/push/subscriptions", 422, body, jwt=e_token) == {
            "code": "invalid_input", "fieldErrors": field_errors}, field_errors
    assert rows_of(e_id) == []
    api("POST", "/push/subscriptions/status", 422, {}, jwt=a_token)
    api("DELETE", "/push/subscriptions/not-a-uuid", 404, jwt=a_token)
    api("GET", "/push/subscriptions", 405, jwt=a_token)
    api("PUT", f"/push/subscriptions/{first['subscriptionId']}", 405, {}, jwt=a_token)

    # 7. Rate limit: the 10th registration request in 60 s passes, the 11th is 429 with Retry-After.
    e_sub = api("POST", "/push/subscriptions", payload=e_device, jwt=e_token)
    headers, limited = api("POST", "/push/subscriptions", 429, e_device, jwt=e_token, with_headers=True)
    assert limited == {"code": "push_registration_rate_limited"}, limited
    assert 1 <= int(headers.get("Retry-After")) <= 60, headers.get("Retry-After")
    assert "Retry-After" in headers.get("Access-Control-Expose-Headers", ""), headers
    assert headers.get("Access-Control-Allow-Origin"), headers
    # Still limited for registration, but status and unsubscribe are never blocked.
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": e_device["endpoint"]}, jwt=e_token) == e_sub
    assert api("DELETE", f"/push/subscriptions/{e_sub['subscriptionId']}", jwt=e_token) == {"enabled": False}
    api("POST", "/push/subscriptions", 429, e_device, jwt=e_token)
    assert rows_of(e_id) == []
    # Other users are not affected.
    assert api("GET", "/push/config", jwt=e_token)["available"] is True

    # 8. Device limit (3) under concurrency, then the 4th device drops the least recently used one.
    devices = [subscription(i) for i in range(6)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(
            lambda d: api("POST", "/push/subscriptions", payload=d, jwt=f_token), devices))
    assert all(r["enabled"] for r in results), results
    kept = rows_of(f_id)
    assert len(kept) == 3, kept
    oldest = kept[0]["id"]
    fourth = api("POST", "/push/subscriptions", payload=subscription(0), jwt=f_token)
    after = {row["id"] for row in rows_of(f_id)}
    assert len(after) == 3 and oldest not in after and fourth["subscriptionId"] in after, (oldest, after)

    # 9. The Data API cannot touch the tables or the functions, even with the owner's JWT.
    for table in ("push_subscriptions", "push_registration_attempts"):
        for token in (None, a_token):
            code, _, _ = raw(base, "GET", f"/rest/v1/{table}?select=*",
                             {"apikey": anon, **({"Authorization": f"Bearer {token}"} if token else {})})
            assert code in (401, 403), (table, code)
    code, _, _ = raw(base, "POST", "/rest/v1/push_subscriptions",
                     {"apikey": anon, "Authorization": f"Bearer {a_token}", "Content-Type": "application/json"},
                     json.dumps({"user_id": a_id, "endpoint": subscription(2)["endpoint"],
                                 "p256dh": FIXTURE_KEYS[2], "auth": AUTH[2]}).encode())
    assert code in (401, 403), code
    for fn, args in (("register_push_subscription", {"p_user_id": a_id, "p_endpoint": subscription(2)["endpoint"],
                                                     "p_p256dh": FIXTURE_KEYS[2], "p_auth": AUTH[2]}),
                     ("consume_push_registration_attempt", {"p_user_id": a_id})):
        code, _, _ = raw(base, "POST", f"/rest/v1/rpc/{fn}",
                         {"apikey": anon, "Authorization": f"Bearer {a_token}", "Content-Type": "application/json"},
                         json.dumps(args).encode())
        assert code in (401, 403, 404), (fn, code)
    assert sorted(r["id"] for r in rows_of(a_id)) == sorted([first["subscriptionId"], second["subscriptionId"]])

    # 10. Developer test send: dedicated token only, test-listed users only, dry run by default.
    for token in ("", anon, a_token, service, dispatch_token, test_token + "x"):
        assert push_test(401, {"userId": a_id}, token=token or "none") == {"code": "unauthenticated"}
    code, _, _ = raw(base, "POST", "/functions/v1/otuge-push-test",
                     {"apikey": anon, "Content-Type": "application/json"}, b'{"userId": "%s"}' % a_id.encode())
    assert code == 401, code
    send(base, "GET", "/functions/v1/otuge-push-test", 405, anon, test_token)
    # B is allowed normal notifications but is not in OTUGE_PUSH_TEST_USER_IDS; C is in neither.
    assert push_test(403, {"userId": b_id}) == {"code": "not_test_user"}
    assert push_test(403, {"userId": c_id}) == {"code": "not_test_user"}
    for extra in ({"title": "x"}, {"body": "x"}, {"url": "https://evil.example"}, {"endpoint": phone["endpoint"]}):
        assert push_test(422, {"userId": a_id, **extra})["code"] == "invalid_input"
    assert push_test(422, {"userId": "ALL"})["fieldErrors"] == {"userId": "required"}
    dry = push_test(200, {"userId": a_id})
    assert dry["mode"] == "mock" and dry["dryRun"] is True, dry
    assert sorted(dry["subscriptionIds"]) == sorted([first["subscriptionId"], second["subscriptionId"]]), dry
    assert push_test(422, {"userId": a_id, "dryRun": False})["fieldErrors"] == {
        "subscriptionId": "required_for_send"}
    # F's subscription is not A's: refused without sending.
    assert push_test(404, {"userId": a_id, "subscriptionId": fourth["subscriptionId"], "dryRun": False}) == {
        "code": "no_subscription"}
    sent_phone = push_test(200, {"userId": a_id, "subscriptionId": first["subscriptionId"], "dryRun": False})
    assert sent_phone == {"mode": "mock", "dryRun": False, "result": {
        "subscriptionId": first["subscriptionId"], "outcome": "delivered", "status": 201, "service": "apple"}}
    sent_tablet = push_test(200, {"userId": a_id, "subscriptionId": second["subscriptionId"], "dryRun": False})
    assert sent_tablet["result"]["service"] == "fcm" and sent_tablet["result"]["outcome"] == "delivered"

    # 11. The two internal tokens are separate: dispatch refuses the push-test token, accepts its own.
    code, _, _ = raw(base, "POST", "/functions/v1/otuge-dispatch",
                     {"Authorization": f"Bearer {test_token}", "Content-Type": "application/json"},
                     json.dumps({"userId": c_id}).encode())
    assert code == 401, code
    _, result = send(base, "POST", "/functions/v1/otuge-dispatch", 200, anon, dispatch_token, {"userId": c_id})
    assert result == {"published": 0, "errors": 0}, result

    # 12. Unsubscribe: own row only, repeat is harmless.
    assert api("DELETE", f"/push/subscriptions/{first['subscriptionId']}", jwt=a_token) == {"enabled": False}
    assert api("DELETE", f"/push/subscriptions/{first['subscriptionId']}", jwt=a_token) == {"enabled": False}
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=a_token) == none
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": tablet["endpoint"]}, jwt=a_token) == second
    # The endpoint is free again, so B (same browser, new login) can register it now.
    assert api("POST", "/push/subscriptions", payload=phone, jwt=b_token)["enabled"] is True

    # 13. Deleting the account removes its subscriptions and rate-limit rows.
    for user_id in (b_id, e_id):
        send(base, "DELETE", f"/auth/v1/admin/users/{user_id}", 200, service, service)
        assert rows_of(user_id) == []
    _, attempts = send(base, "GET", f"/rest/v1/push_registration_attempts?user_id=eq.{e_id}&select=id",
                       200, service, service)
    assert attempts == [], attempts

    # 14. No endpoint, browser key, auth secret, VAPID private key or token in responses or logs.
    logs = edge_runtime_logs()
    assert "[OTUGE_PUSH] test_send mode=mock service=fcm status=201 outcome=delivered" in logs
    assert "[OTUGE_PUSH] registration_rate_limited" in logs
    everything = logs + "\n".join(responses)
    secrets = [phone["endpoint"], tablet["endpoint"], "otuge-smoke-", vapid_private, test_token, dispatch_token,
               *FIXTURE_KEYS, *AUTH]
    for secret in secrets:
        assert secret not in everything, f"leaked: {secret[:8]}…"
    assert vapid_public not in logs, "the public key is returned by /push/config but never logged"

    for user_id in (a_id, f_id, c_id):
        send(base, "DELETE", f"/auth/v1/admin/users/{user_id}", 200, service, service)
    print("push smoke: ok")


if __name__ == "__main__":
    main()
