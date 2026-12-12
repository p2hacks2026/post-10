"""GVRM registration with STORE and DEFLATE archives over HTTP (#54, PR #58).

Run from the repo root against a local Supabase stack in OTUGE_LLM_MODE=mock. Synthetic users
(@example.test) and synthetic archives only. The archives are written to a non-seekable stream, so
Python's zipfile emits data descriptors (flag 0x0008) like JSZip's streamFiles output in PR #58.

Optional, local only: OTUGE_GVRM_FIXTURE_DIR=<dir> also registers every *.gvrm in that directory
(for example archives generated with PR #58's GVRM.save) and prints the finish time. Archives over
50 MiB must be refused when the upload is reserved. Never point it at personal scans in CI.
"""

import io
import json
import os
from pathlib import Path
import re
import shlex
import struct
import subprocess
import time
from urllib.parse import urlparse
import uuid
import zipfile

from initial_flow_smoke import build_synthetic_minimal_gvrm, send

MiB = 1024 * 1024
MAX_UPLOAD_BYTES = 50 * MiB
CONFIG = Path(__file__).resolve().parents[1] / "config.toml"


def edge_runtime_logs():
    """Logs of the local Edge Runtime container started by `supabase functions serve`."""
    project_id = re.search(r'^project_id = "([^"]+)"', CONFIG.read_text(), re.M).group(1)
    result = subprocess.run(["docker", "logs", f"supabase_edge_runtime_{project_id}"],
                            capture_output=True, text=True, errors="replace", check=True)
    return result.stdout + result.stderr


class _Unseekable(io.RawIOBase):
    """Write-only sink without seek(), so zipfile uses data descriptors."""

    def __init__(self):
        self.buffer = io.BytesIO()

    def writable(self):
        return True

    def write(self, data):
        return self.buffer.write(data)


def build_gvrm(method, ply_body=4096, vrm_body=2048, extra=None, streamed=True):
    """Synthetic GVRM: GLB header + zeros, PLY header + patterned body, small JSON object."""
    glb = bytearray(12 + vrm_body)
    glb[0:12] = b"glTF" + struct.pack("<II", 2, len(glb))
    sink = _Unseekable() if streamed else io.BytesIO()
    with zipfile.ZipFile(sink, "w", compression=method, compresslevel=3 if method == zipfile.ZIP_DEFLATED else None) as zf:
        zf.writestr("model.vrm", bytes(glb))
        with zf.open("model.ply", "w", force_zip64=False) as entry:
            entry.write(b"ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nend_header\n")
            chunk = bytes(range(256)) * 4096  # 1 MiB, compresses well
            remaining = ply_body
            while remaining > 0:
                piece = chunk[: min(len(chunk), remaining)]
                entry.write(piece)
                remaining -= len(piece)
        zf.writestr("data.json", json.dumps({"modelScale": 1.0, "splatVertexIndices": [0]}))
        for name, data in (extra or {}).items():
            zf.writestr(name, data)
    return (sink.buffer if streamed else sink).getvalue()


def zip_entries(data):
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        return {info.filename: info for info in zf.infolist()}


def patch_entry(data, name, *, method=None, flag_or=0, crc_xor=0):
    """Rewrites method/flags/CRC of one entry in both the local header and the central directory."""
    out = bytearray(data)
    encoded = name.encode()
    for signature, flags_at, method_at, crc_at, name_len_at, name_at in (
        (b"PK\x03\x04", 6, 8, 14, 26, 30),
        (b"PK\x01\x02", 8, 10, 16, 28, 46),
    ):
        position = out.find(signature)
        while position >= 0:
            name_len = struct.unpack_from("<H", out, position + name_len_at)[0]
            if bytes(out[position + name_at: position + name_at + name_len]) == encoded:
                flags = struct.unpack_from("<H", out, position + flags_at)[0]
                struct.pack_into("<H", out, position + flags_at, flags | flag_or)
                if method is not None:
                    struct.pack_into("<H", out, position + method_at, method)
                if crc_xor and signature == b"PK\x01\x02":
                    crc = struct.unpack_from("<I", out, position + crc_at)[0]
                    struct.pack_into("<I", out, position + crc_at, crc ^ crc_xor)
            position = out.find(signature, position + 4)
    return bytes(out)


def corrupt_payload(data, name):
    info = zip_entries(data)[name]
    header_len = 30 + struct.unpack_from("<H", data, info.header_offset + 26)[0] + \
        struct.unpack_from("<H", data, info.header_offset + 28)[0]
    middle = info.header_offset + header_len + info.compress_size // 2
    out = bytearray(data)
    for i in range(16):
        out[middle + i] ^= 0x5A
    return bytes(out)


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
            "email": f"otuge-gvrm-{uuid.uuid4()}@example.test",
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

    def prepare(jwt):
        api("PUT", "/profile", payload={"occupation": "研究者", "about": "散歩が好き",
                                         "gender": "回答しない", "birthDate": "1990-01-01"}, jwt=jwt)
        consent = api("GET", "/llm-consent", jwt=jwt)
        api("PUT", "/llm-consent", payload={"version": consent["version"], "accepted": True}, jwt=jwt)

    def register(jwt, data, label, expected=200):
        upload = api("POST", "/avatars/uploads",
                     payload={"byteSize": len(data), "requestKey": f"{label}-{uuid.uuid4()}"}, jwt=jwt)
        send(base, "POST", f"/storage/v1/object/{upload['bucket']}/{upload['objectKey']}",
             200, anon, jwt, data=data)
        started = time.monotonic()
        result = api("POST", f"/avatars/uploads/{upload['uploadId']}/finish", expected, jwt=jwt)
        elapsed = time.monotonic() - started
        if expected == 200:
            assert result == {"avatarId": upload["uploadId"]}, (label, result)
        else:
            assert result == {"code": "invalid_input", "fieldErrors": {"file": "invalid_gvrm"}}, (label, result)
        return upload["uploadId"], elapsed

    def wait_published(jwt):
        deadline = time.monotonic() + 30
        latest = api("GET", "/fortunes/latest", jwt=jwt)
        while latest["status"] == "waiting" and time.monotonic() < deadline:
            time.sleep(0.25)
            latest = api("GET", "/fortunes/latest", jwt=jwt)
        assert latest["status"] == "published", api("GET", "/me", jwt=jwt)
        return latest

    store = build_gvrm(zipfile.ZIP_STORED)
    deflate = build_gvrm(zipfile.ZIP_DEFLATED)
    for archive, method in ((store, zipfile.ZIP_STORED), (deflate, zipfile.ZIP_DEFLATED)):
        for info in zip_entries(archive).values():
            assert info.compress_type == method and info.flag_bits & 0x08, info

    # 1. New registration with the pre-PR #58 format (STORE + data descriptors), then the initial fortune.
    owner_id, token = make_user()
    prepare(token)
    store_id, _ = register(token, store, "store")
    published = wait_published(token)

    # 2. Replacement with the PR #58 format (DEFLATE + data descriptors). The published fortune is kept.
    deflate_id, _ = register(token, deflate, "deflate")
    assert api("GET", "/me", jwt=token)["avatar"] == {"id": deflate_id}
    assert api("GET", "/fortunes/latest", jwt=token) == published

    # 3. Broken or unsupported DEFLATE archives are refused and the active avatar stays.
    bad_samples = [
        ("corrupt-deflate", corrupt_payload(deflate, "model.ply")),
        ("crc-mismatch", patch_entry(deflate, "data.json", crc_xor=0x1)),
        ("lzma-method", patch_entry(deflate, "model.vrm", method=14)),
        ("encrypted", patch_entry(deflate, "model.ply", flag_or=0x1)),
        ("truncated-deflate", deflate[:-40]),
        ("extra-entry-over-cap", build_gvrm(zipfile.ZIP_DEFLATED, extra={"x.bin": b"\0" * (2 * MiB)})),
        # Declares 200 MiB+ of PLY in a small archive: refused from the central directory alone.
        ("over-uncompressed-cap", build_gvrm(zipfile.ZIP_DEFLATED, ply_body=200 * MiB)),
    ]
    for label, data in bad_samples:
        assert len(data) < MAX_UPLOAD_BYTES, (label, len(data))
        register(token, data, label, expected=422)
        assert api("GET", "/me", jwt=token)["avatar"] == {"id": deflate_id}, label
    assert api("GET", "/fortunes/latest", jwt=token) == published

    # 3b. A user-chosen entry name never reaches the logs: only the code and "other" are written.
    marker = f"otuge-private-name-{uuid.uuid4().hex}"
    named = patch_entry(build_gvrm(zipfile.ZIP_DEFLATED, extra={f"{marker}.bin": b"synthetic"}),
                        f"{marker}.bin", method=14)
    register(token, named, "named-extra", expected=422)
    deadline = time.monotonic() + 10
    logs = edge_runtime_logs()
    while "gvrm_validation_rejected:unsupported_entry_mode:other" not in logs and time.monotonic() < deadline:
        time.sleep(0.5)
        logs = edge_runtime_logs()
    assert "gvrm_validation_rejected:unsupported_entry_mode:other" in logs, "expected the sanitized rejection log"
    assert marker not in logs, "a user-chosen ZIP entry name was written to the logs"
    for code in re.findall(r'gvrm_validation_rejected:([^\s"\\]*)', logs):
        assert re.fullmatch(r"[a-z_]+(:(model\.vrm|model\.ply|data\.json|other))?", code), code

    # 4. Under 50 MiB compressed but over 50 MiB uncompressed: accepted (separate uncompressed cap).
    large = build_gvrm(zipfile.ZIP_DEFLATED, ply_body=96 * MiB)
    assert len(large) < 2 * MiB and sum(i.file_size for i in zip_entries(large).values()) > 96 * MiB
    large_id, large_seconds = register(token, large, "large-uncompressed")
    assert api("GET", "/me", jwt=token)["avatar"] == {"id": large_id}
    print(f"large DEFLATE ({len(large)} B -> >96 MiB) finish {large_seconds:.2f}s")

    # 5. Reservations over 50 MiB are refused as before, whatever the format.
    too_big = api("POST", "/avatars/uploads",
                  payload={"byteSize": MAX_UPLOAD_BYTES + 1, "requestKey": "too-big"}, expected=422, jwt=token)
    assert too_big == {"code": "invalid_input", "fieldErrors": {"byteSize": "out_of_range"}}, too_big

    # 6. A second user registers with DEFLATE from the start (new registration path).
    _, other = make_user()
    prepare(other)
    register(other, deflate, "first-deflate")
    wait_published(other)

    # The existing minimal STORE fixture used by the other smoke tests still passes.
    register(other, build_synthetic_minimal_gvrm(), "minimal-store")

    # Optional: archives produced by PR #58's real GVRM.save (local runs only).
    fixture_dir = os.environ.get("OTUGE_GVRM_FIXTURE_DIR")
    if fixture_dir:
        for name in sorted(os.listdir(fixture_dir)):
            if not name.endswith(".gvrm"):
                continue
            with open(os.path.join(fixture_dir, name), "rb") as handle:
                data = handle.read()
            if len(data) > MAX_UPLOAD_BYTES:
                api("POST", "/avatars/uploads",
                    payload={"byteSize": len(data), "requestKey": f"fixture-{name}"}, expected=422, jwt=token)
                print(f"fixture {name}: {len(data)} B refused at reservation (over 50 MiB)")
                continue
            avatar_id, seconds = register(token, data, f"fixture-{name}")
            assert api("GET", "/me", jwt=token)["avatar"] == {"id": avatar_id}
            print(f"fixture {name}: {len(data)} B accepted, finish {seconds:.2f}s")
        assert api("GET", "/fortunes/latest", jwt=token) == published

    print("avatar_gvrm_smoke: ok")


if __name__ == "__main__":
    main()
