"""Web Push subscription API and developer test send over HTTP (Issue #9, Phase 1).

Run from the repo root against a local Supabase stack started by backend-ci.sh (serve), which runs the
functions with OTUGE_PUSH_MODE=mock, a throwaway VAPID key pair generated for the run, and
OTUGE_PUSH_LIVE_USER_IDS set to the two fixed test users below. In mock mode the sender encrypts and
signs every message but never opens a connection: no Apple, Google or Mozilla server is contacted.

Synthetic users (@example.test) and fixture browser keys only (public P-256 points whose private keys
were discarded; nothing here can decrypt a message).
"""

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

# Must match OTUGE_PUSH_LIVE_USER_IDS written by backend-ci.sh (serve).
ALLOWED_A = "0e5c0000-0000-4000-8000-00000000a001"
ALLOWED_B = "0e5c0000-0000-4000-8000-00000000a002"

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

    def make_user(user_id=None):
        if user_id:
            # Fixed ids so OTUGE_PUSH_LIVE_USER_IDS can name them; remove leftovers of earlier local runs.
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

    def api(method, path, expected=200, payload=None, jwt=None):
        headers, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, jwt, payload)
        assert headers.get("Cache-Control") == "private, no-store", path
        responses.append(json.dumps(result))
        return result

    def push_test(expected, payload, token=service, key=anon):
        _, result = send(base, "POST", "/functions/v1/otuge-push-test", expected, key, token, payload)
        responses.append(json.dumps(result))
        return result

    def subscription(i, endpoint=None):
        return {
            "endpoint": endpoint or f"https://fcm.googleapis.com/fcm/send/otuge-smoke-{uuid.uuid4()}",
            "expirationTime": None,
            "keys": {"p256dh": FIXTURE_KEYS[i], "auth": AUTH[i]},
        }

    a_id, a_token = make_user(ALLOWED_A)
    b_id, b_token = make_user(ALLOWED_B)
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

    # 3. Config: the public key only, and only for listed users.
    config = api("GET", "/push/config", jwt=a_token)
    assert config == {"available": True, "publicKey": vapid_public}, config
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

    # 6. Invalid input never reaches the DB.
    bad_bodies = [
        ({**tablet, "endpoint": "http://fcm.googleapis.com/fcm/send/x"}, {"endpoint": "unsupported_push_service"}),
        ({**tablet, "endpoint": "https://127.0.0.1/fcm/send/x"}, {"endpoint": "unsupported_push_service"}),
        ({**tablet, "endpoint": "https://kong:8000/rest/v1/"}, {"endpoint": "unsupported_push_service"}),
        ({**tablet, "endpoint": "https://fcm.googleapis.com.evil.example/x"}, {"endpoint": "unsupported_push_service"}),
        ({**tablet, "keys": {"p256dh": "B" + "A" * 86, "auth": AUTH[1]}}, {"keys.p256dh": "invalid"}),
        ({**tablet, "keys": {"p256dh": FIXTURE_KEYS[1], "auth": "short"}}, {"keys.auth": "invalid"}),
        ({**tablet, "expirationTime": "tomorrow"}, {"expirationTime": "invalid"}),
        ({"endpoint": tablet["endpoint"]}, {"keys": "required"}),
        ({**tablet, "padding": "x" * 5000}, {"body": "too_large"}),
    ]
    for body, field_errors in bad_bodies:
        assert api("POST", "/push/subscriptions", 422, body, jwt=a_token) == {
            "code": "invalid_input", "fieldErrors": field_errors}, field_errors
    api("POST", "/push/subscriptions/status", 422, {}, jwt=a_token)
    api("DELETE", "/push/subscriptions/not-a-uuid", 404, jwt=a_token)
    api("GET", "/push/subscriptions", 405, jwt=a_token)
    api("PUT", f"/push/subscriptions/{first['subscriptionId']}", 405, {}, jwt=a_token)

    # 7. The Data API cannot touch the table or the function, even with the owner's JWT.
    for token in (None, a_token):
        code, _, _ = raw(base, "GET", "/rest/v1/push_subscriptions?select=*",
                         {"apikey": anon, **({"Authorization": f"Bearer {token}"} if token else {})})
        assert code in (401, 403), code
    code, _, _ = raw(base, "POST", "/rest/v1/push_subscriptions",
                     {"apikey": anon, "Authorization": f"Bearer {a_token}", "Content-Type": "application/json"},
                     json.dumps({"user_id": a_id, "endpoint": subscription(2)["endpoint"],
                                 "p256dh": FIXTURE_KEYS[2], "auth": AUTH[2]}).encode())
    assert code in (401, 403), code
    code, _, _ = raw(base, "POST", "/rest/v1/rpc/register_push_subscription",
                     {"apikey": anon, "Authorization": f"Bearer {a_token}", "Content-Type": "application/json"},
                     json.dumps({"p_user_id": a_id, "p_endpoint": subscription(2)["endpoint"],
                                 "p_p256dh": FIXTURE_KEYS[2], "p_auth": AUTH[2]}).encode())
    assert code in (401, 403, 404), code
    _, rows = send(base, "GET", f"/rest/v1/push_subscriptions?user_id=eq.{a_id}&select=id", 200, service, service)
    assert sorted(r["id"] for r in rows) == sorted([first["subscriptionId"], second["subscriptionId"]]), rows

    # 8. Developer test send: service role only, listed users only, fixed message, mock transport.
    target = {"userId": a_id}
    for token, key in ((None, anon), (anon, anon), (a_token, anon)):
        push_test(401, target, token=token, key=key)
    _, _ = send(base, "GET", "/functions/v1/otuge-push-test", 405, anon, service)
    assert push_test(403, {"userId": c_id}) == {"code": "not_test_user"}
    for extra in ({"title": "x"}, {"body": "x"}, {"url": "https://evil.example"}, {"endpoint": phone["endpoint"]}):
        result = push_test(422, {**target, **extra})
        assert result["code"] == "invalid_input", result
    assert push_test(422, {"userId": "ALL"})["fieldErrors"] == {"userId": "required"}
    assert push_test(404, {"userId": b_id}) == {"code": "no_subscription"}
    dry = push_test(200, {**target, "dryRun": True})
    assert dry["mode"] == "mock" and dry["dryRun"] is True, dry
    assert sorted(dry["subscriptionIds"]) == sorted([first["subscriptionId"], second["subscriptionId"]]), dry
    sent = push_test(200, target)
    assert sent["mode"] == "mock" and sent["dryRun"] is False, sent
    assert sorted((r["service"], r["outcome"], r["status"]) for r in sent["results"]) == [
        ("apple", "delivered", 201), ("fcm", "delivered", 201)], sent
    one = push_test(200, {**target, "subscriptionId": second["subscriptionId"]})
    assert [r["subscriptionId"] for r in one["results"]] == [second["subscriptionId"]], one
    assert push_test(404, {**target, "subscriptionId": str(uuid.uuid4())}) == {"code": "no_subscription"}

    # 9. Unsubscribe: own row only, repeat is harmless.
    assert api("DELETE", f"/push/subscriptions/{first['subscriptionId']}", jwt=a_token) == {"enabled": False}
    assert api("DELETE", f"/push/subscriptions/{first['subscriptionId']}", jwt=a_token) == {"enabled": False}
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": phone["endpoint"]}, jwt=a_token) == none
    assert api("POST", "/push/subscriptions/status", payload={"endpoint": tablet["endpoint"]}, jwt=a_token) == second
    # The endpoint is free again, so B (same browser, new login) can register it now.
    assert api("POST", "/push/subscriptions", payload=phone, jwt=b_token)["enabled"] is True

    # 10. Deleting the account removes its subscriptions.
    send(base, "DELETE", f"/auth/v1/admin/users/{b_id}", 200, service, service)
    _, rows = send(base, "GET", f"/rest/v1/push_subscriptions?user_id=eq.{b_id}&select=id", 200, service, service)
    assert rows == [], rows

    # 11. No endpoint, browser key, auth secret or VAPID private key in responses or function logs.
    logs = edge_runtime_logs()
    assert "[OTUGE_PUSH] test_send mode=mock service=fcm status=201 outcome=delivered" in logs
    everything = logs + "\n".join(responses)
    secrets = [phone["endpoint"], tablet["endpoint"], "otuge-smoke-", vapid_private, *FIXTURE_KEYS, *AUTH]
    for secret in secrets:
        assert secret not in everything, f"leaked: {secret[:16]}…"
    assert vapid_public not in logs, "the public key is returned by /push/config but never logged"

    send(base, "DELETE", f"/auth/v1/admin/users/{a_id}", 200, service, service)
    print("push smoke: ok")


if __name__ == "__main__":
    main()
