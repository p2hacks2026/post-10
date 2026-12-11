"""GET /fortunes/latest with the dev static pose over HTTP (0005_static_pose_render.sql).

Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock, after the other
smoke tests (it changes which poses are active). Applies the dev seed
(supabase/seeds/dev/static_pose_dev.sql + dev_disable_legacy_poses.sql) through `docker exec psql`
on the local DB container, then restores every pose's is_active flag at the end. The dev pose
(material poseId pose_dev_apose, used by two scenarios) is a hand-made fictional pose; no
third-party pose data is used. Also checks that the FE fixture matches the seed.
"""

import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import time
from urllib.parse import urlparse
import uuid

from initial_flow_smoke import build_synthetic_minimal_gvrm, send

ROOT = Path(__file__).resolve().parents[2]
SEED_DIR = ROOT / "supabase" / "seeds" / "dev"
FIXTURE = ROOT / "specs" / "002-oracle-web-mvp" / "contracts" / "fixtures" / "fortune-latest-static-pose.json"
DEV_SCENARIOS = {"scn_dev_apose_station", "scn_dev_apose_evening"}


def db_container():
    config = (ROOT / "supabase" / "config.toml").read_text(encoding="utf-8")
    project_id = re.search(r'^project_id = "([^"]+)"', config, re.M).group(1)
    return f"supabase_db_{project_id}"


def psql(container, sql=None, file=None):
    cmd = ["docker", "exec", "-i", container, "psql", "-U", "postgres", "-d", "postgres",
           "-v", "ON_ERROR_STOP=1", "-q", "-At"]
    if sql is not None:
        cmd += ["-c", sql]
        return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    with open(file, encoding="utf-8") as f:
        return subprocess.run(cmd, check=True, stdin=f, capture_output=True, text=True).stdout


def seed_display_settings():
    """The display_settings literal of the dev seed (the expected render data)."""
    text = (SEED_DIR / "static_pose_dev.sql").read_text(encoding="utf-8")
    return json.loads(re.search(r"\$json\$(.*?)\$json\$", text, re.S).group(1))


def main():
    status = json.loads(subprocess.check_output(
        [*shlex.split(os.environ.get("OTUGE_SUPABASE_CLI", "npx supabase")),
         "status", "--output-format", "json"], text=True
    ))
    base = status["API_URL"]
    assert urlparse(base).hostname in ("127.0.0.1", "localhost")
    service = status["SERVICE_ROLE_KEY"]
    anon = status["ANON_KEY"]
    container = db_container()

    # Remember is_active for every pose so the local DB is left as it was.
    snapshot = psql(container, "SELECT coalesce(json_agg(json_build_object('id', id, 'active', is_active)), '[]') "
                               "FROM public.pose_versions")
    try:
        psql(container, file=SEED_DIR / "static_pose_dev.sql")
        psql(container, file=SEED_DIR / "static_pose_dev.sql")  # idempotent
        psql(container, file=SEED_DIR / "dev_disable_legacy_poses.sql")
        active = psql(container, "SELECT string_agg(pose_id, ',' ORDER BY pose_id) FROM public.pose_versions "
                                 "WHERE is_active").strip()
        assert set(active.split(",")) == DEV_SCENARIOS, active
        assert psql(container, "SELECT count(*) FROM public.pose_versions "
                               "WHERE display_settings->>'poseId' = 'pose_dev_apose'").strip() == "2"
        assert psql(container, "SELECT display_settings FROM public.pose_versions "
                               "WHERE pose_id = 'pose_001'").strip() == "{}", "pose_001 is unchanged"
        run_flow(base, service, anon)
    finally:
        psql(container,
             "UPDATE public.pose_versions p SET is_active = s.active "
             f"FROM json_to_recordset('{snapshot.strip()}'::json) AS s(id uuid, active boolean) "
             "WHERE p.id = s.id AND p.is_active IS DISTINCT FROM s.active")
        # Newly inserted rows (the dev scenarios on a fresh DB) are switched off again.
        psql(container,
             "UPDATE public.pose_versions SET is_active = false "
             "WHERE display_settings->>'poseId' = 'pose_dev_apose' "
             f"AND id NOT IN (SELECT id FROM json_to_recordset('{snapshot.strip()}'::json) AS s(id uuid, active boolean))")

    print("OTUGE static pose smoke test passed")


def run_flow(base, service, anon):
    credentials = {"email": f"otuge-pose-{uuid.uuid4()}@example.test", "password": str(uuid.uuid4())}
    send(base, "POST", "/auth/v1/admin/users", 200, service, service, {**credentials, "email_confirm": True})
    _, session = send(base, "POST", "/auth/v1/token?grant_type=password", 200, anon, payload=credentials)
    token = session["access_token"]

    def api(method, path, expected=200, payload=None):
        headers, result = send(base, method, "/functions/v1/otuge-api" + path, expected, anon, token, payload)
        assert headers.get("Cache-Control") == "private, no-store", path
        return result

    api("PUT", "/profile", payload={"occupation": "研究者", "about": "散歩が好き",
                                     "gender": "回答しない", "birthDate": "1990-01-01"})
    consent = api("GET", "/llm-consent")
    api("PUT", "/llm-consent", payload={"version": consent["version"], "accepted": True})
    avatar = build_synthetic_minimal_gvrm()
    upload = api("POST", "/avatars/uploads", payload={"byteSize": len(avatar), "requestKey": "pose-avatar"})
    send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}", 200, anon, token,
         data=avatar)
    api("POST", f"/avatars/uploads/{upload['uploadId']}/finish")

    deadline = time.monotonic() + 30
    latest = api("GET", "/fortunes/latest")
    while latest["status"] == "waiting" and time.monotonic() < deadline:
        time.sleep(0.25)
        latest = api("GET", "/fortunes/latest")
    assert latest["status"] == "published", api("GET", "/me")

    expected = seed_display_settings()
    pose = latest["fortune"]["render"]["pose"]
    assert pose.get("scenarioId") in DEV_SCENARIOS, pose
    assert pose == {
        "scenarioId": pose["scenarioId"],
        "poseId": "pose_dev_apose",
        "cameraId": "cheki_fullbody_angle",
        "backgroundId": "bg_dev_gradient",
        "camera": expected["camera"],
        "staticPose": expected["staticPose"],
    }, pose
    # The FE fixture carries the same render data as the dev seed.
    fixture_pose = json.loads(FIXTURE.read_text(encoding="utf-8"))["fortune"]["render"]["pose"]
    assert {k: v for k, v in fixture_pose.items() if k != "scenarioId"} == \
        {k: v for k, v in pose.items() if k != "scenarioId"}, "fixture differs from the seed"
    assert fixture_pose["scenarioId"] in DEV_SCENARIOS
    assert set(latest["fortune"]) == {"id", "publishDate", "targetDate", "targetAt", "body", "render"}
    assert set(latest["fortune"]["render"]) == {"avatar", "pose", "image"}
    raw = json.dumps(latest, ensure_ascii=False)
    for secret in ("dev-handmade", "assetUrl", "frameSeconds", "renderFormat", "license", "OTUGE Dev Pose",
                   "両腕を体の横に", "夕方の帰り道で、両腕"):
        assert secret not in raw, secret

    # Stop hides the render data; the HTTP shape is the same as 0004.
    assert api("PUT", "/delivery", payload={"enabled": False}) == {"enabled": False, "resumeOn": None}
    assert api("GET", "/fortunes/latest") == {"status": "stopped"}


if __name__ == "__main__":
    main()
