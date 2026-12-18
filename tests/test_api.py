import io
import json
import threading
import urllib.error
import urllib.request
import zipfile

import pytest
import yaml

from lme_studio.app import create_server


@pytest.fixture(scope="module")
def live_server():
    server = create_server(host="127.0.0.1", port=0, quiet=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    yield base
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def fetch(base, path, payload=None, method=None, raw=None):
    data = raw if raw is not None else (json.dumps(payload).encode("utf-8") if payload is not None else None)
    headers = {"Content-Type": "application/json"} if data is not None or method == "POST" else {}
    request = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


def fetch_json(base, path, payload=None, method=None, raw=None):
    status, headers, body = fetch(base, path, payload, method, raw)
    return status, headers, json.loads(body.decode("utf-8"))


def test_static_pages_and_health(live_server):
    status, headers, body = fetch(live_server, "/")
    assert status == 200
    assert headers["Content-Type"].startswith("text/html")
    assert "LME Studio" in body.decode("utf-8")
    status, _, body = fetch(live_server, "/static/app.js")
    assert status == 200
    assert b"LME Studio" in body or b"WORKBENCH" in body

    status, _, data = fetch_json(live_server, "/api/health")
    assert status == 200
    assert data["ok"] is True
    assert data["name"] == "LME Studio"
    assert set(data["runner"]) >= {"available", "path", "source", "message"}


def test_library_and_example_endpoints(live_server):
    status, _, library = fetch_json(live_server, "/api/library")
    assert status == 200
    assert len(library["substituents"]) >= 25
    assert library["substituents"][0]["id"] == "methyl"
    assert library["categories"]["fluoro"] == "含氟"

    status, _, example = fetch_json(live_server, "/api/example")
    assert status == 200
    assert example["filename"] == "paracetamol.xyz"
    assert example["content"].splitlines()[0] == "20"


def test_molecule_parse_and_preview(live_server):
    status, _, example = fetch_json(live_server, "/api/example")
    status, _, parsed = fetch_json(
        live_server,
        "/api/molecule/parse",
        {"filename": example["filename"], "content": example["content"]},
    )
    assert status == 200
    assert parsed["molecule"]["formula"] == "C8H9NO2"
    assert parsed["molecule"]["atom_count"] == 20
    assert len(parsed["molecule"]["bonds"]) == 20
    assert parsed["notes"]

    status, _, preview = fetch_json(
        live_server,
        "/api/preview",
        {
            "molecule": parsed["molecule"],
            "steps": [{"center": 6, "replace": 16, "substituentId": "fluoro"}],
        },
    )
    assert status == 200
    assert preview["molecule"]["formula"] == "C8H8FNO2"
    assert preview["molecule"]["atoms"][16]["element"] == "F"


def test_workflow_and_export_response(live_server, project_payload):
    status, _, data = fetch_json(live_server, "/api/workflow", project_payload)
    assert status == 200
    assert data["combinationCount"] == 2
    assert data["slug"] == "test-molecule"
    workflow = yaml.safe_load(data["workflow"])
    assert workflow["base"] == "molecule.xyz"
    assert len(workflow["steps"]) == 4
    assert data["manifest"]["sites"][0]["substituents"][0]["id"] == "fluoro"

    status, headers, body = fetch(live_server, "/api/export", project_payload)
    assert status == 200
    assert headers["Content-Type"] == "application/zip"
    assert 'filename="test-molecule.zip"' in headers["Content-Disposition"]
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        names = set(archive.namelist())
    assert {"workflow.inp.yaml", "molecule.xyz", "manifest.json"} <= names


def test_invalid_payload_gets_json_error(live_server, project_payload):
    status, headers, data = fetch_json(live_server, "/api/workflow", {"name": "empty", "sites": []})
    assert status == 400
    assert data["ok"] is False
    assert "请先载入" in data["error"]
    assert headers["Content-Type"].startswith("application/json")

    status, _, data = fetch_json(live_server, "/api/nope")
    assert status == 404
    assert data["ok"] is False


def test_cancel_accepts_empty_request_body(live_server):
    # The UI's fetch helper sends no body for a bodyless POST.  It must reach
    # the route and produce the domain 404 instead of an invalid-JSON 400.
    status, _, data = fetch_json(live_server, "/api/jobs/deadbeef0000/cancel", method="POST", raw=b"")
    assert status == 404
    assert data["ok"] is False
    assert "找不到该运行任务" in data["error"]
