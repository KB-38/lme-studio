"""HTTP application for LME Studio.

The server is deliberately small and local-first: it serves the static
interface, exposes a JSON API, builds workflow archives and (optionally) runs
the native ``lmers`` executable on the user's machine.
"""

from __future__ import annotations

import argparse
import errno
import json
import logging
import mimetypes
import re
import sys
import threading
import traceback
import urllib.parse
import webbrowser
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Mapping

import yaml

from . import __version__
from .chemistry import SubstitutionError, preview_substitutions
from .library import combined_library, library_payload
from .models import (
    Molecule,
    parse_molecule,
    parse_substituent,
    substituent_to_lme_text,
)
from .runner import JobManager, RunnerError, detect_lmers, resolve_runner_path
from .workflow import (
    ProjectError,
    build_project,
    generate_workflow,
    project_manifest,
    project_zip,
)

LOGGER = logging.getLogger("lme_studio")
ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
MAX_BODY = 8 * 1024 * 1024
JOB_ROUTE = re.compile(r"^/api/jobs/([a-f0-9]{12})(?:/(download|cancel|output))?$")

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".woff2": "font/woff2",
    ".map": "application/json; charset=utf-8",
}


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


@dataclass
class AppState:
    lmers: str | None = None
    manager: JobManager = field(default_factory=JobManager)

    def runner_info(self) -> dict[str, Any]:
        return detect_lmers(self.lmers).to_dict()


class StudioServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    state: AppState

    def __init__(self, address: tuple[str, int], state: AppState, quiet: bool = False) -> None:
        self.state = state
        self.quiet = quiet
        super().__init__(address, Handler)


def _example_path() -> Path | None:
    for candidate in (
        ROOT / "data" / "paracetamol.xyz",
        ROOT / "examples" / "paracetamol.xyz",
        ROOT.parent / "examples" / "paracetamol.xyz",
    ):
        if candidate.is_file():
            return candidate
    return None


class Handler(BaseHTTPRequestHandler):
    server: StudioServer
    protocol_version = "HTTP/1.1"
    server_version = f"LMEStudio/{__version__}"

    # -- low-level responses ------------------------------------------------

    def log_message(self, fmt: str, *args: Any) -> None:
        if not self.server.quiet:
            LOGGER.debug("%s - %s", self.address_string(), fmt % args)

    def _security_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; "
            "worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        )

    def _send_bytes(
        self,
        status: int,
        body: bytes,
        content_type: str,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self._security_headers()
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _json(self, status: int, payload: Mapping[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def _error_json(self, status: int, message: str) -> None:
        self._json(status, {"ok": False, "error": message})

    def _read_json(self) -> dict[str, Any]:
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            raise ApiError("请求缺少 Content-Length")
        try:
            length = int(length_header)
        except ValueError as exc:
            raise ApiError("Content-Length 无效") from exc
        if length < 0 or length > MAX_BODY:
            raise ApiError("请求内容过大（上限 8 MB）", 413)
        body = self.rfile.read(length)
        # Endpoints such as POST /api/jobs/<id>/cancel need no payload; accept
        # a body-less JSON request as an empty object.
        if not body.strip():
            return {}
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError("请求体不是有效的 UTF-8 JSON") from exc
        if not isinstance(payload, dict):
            raise ApiError("JSON 顶层必须是对象")
        return payload

    # -- routing ------------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802
        try:
            self._handle_get()
        except ApiError as exc:
            self._error_json(exc.status, exc.message)
        except Exception:  # pragma: no cover - defensive server boundary
            LOGGER.exception("Unhandled GET failure")
            self._error_json(500, "服务器内部错误，请查看终端日志。")

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_POST(self) -> None:  # noqa: N802
        try:
            self._handle_post()
        except ApiError as exc:
            self._error_json(exc.status, exc.message)
        except ProjectError as exc:
            self._error_json(400, str(exc))
        except RunnerError as exc:
            self._error_json(400, str(exc))
        except SubstitutionError as exc:
            self._error_json(400, str(exc))
        except (ValueError, KeyError) as exc:
            self._error_json(400, str(exc) or "请求数据无效")
        except Exception:  # pragma: no cover - defensive server boundary
            LOGGER.exception("Unhandled POST failure")
            self._error_json(500, "服务器内部错误，请查看终端日志。")

    def _handle_get(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        if path == "/api/health":
            self._json(
                200,
                {
                    "ok": True,
                    "name": "LME Studio",
                    "version": __version__,
                    "runner": self.server.state.runner_info(),
                },
            )
            return
        if path == "/api/library":
            self._json(200, {"ok": True, **library_payload()})
            return
        if path == "/api/example":
            example = _example_path()
            if example is None:
                raise ApiError("示例文件不存在", 404)
            self._json(
                200,
                {
                    "ok": True,
                    "filename": example.name,
                    "content": example.read_text(encoding="utf-8"),
                },
            )
            return
        match = JOB_ROUTE.fullmatch(path)
        if match:
            job_id, action = match.groups()
            try:
                job = self.server.state.manager.get(job_id)
            except KeyError as exc:
                raise ApiError("找不到该运行任务（服务器重启后任务不会保留）", 404) from exc
            if action == "download":
                try:
                    data, filename = self.server.state.manager.archive(job_id)
                except RunnerError as exc:
                    raise ApiError(str(exc), 409) from exc
                self._send_bytes(
                    200,
                    data,
                    "application/zip",
                    {
                        "Content-Disposition": f'attachment; filename="{filename}"',
                        "Cache-Control": "no-store",
                    },
                )
                return
            if action == "output":
                requested = urllib.parse.parse_qs(parsed.query).get("path", [""])[0]
                output = next((item for item in job.outputs if item["path"] == requested), None)
                if output is None:
                    raise ApiError("找不到该结果结构", 404)
                try:
                    structure_path = (job.directory / output["path"]).resolve()
                    structure_path.relative_to(job.directory.resolve())
                    content = structure_path.read_text(encoding="utf-8")
                    molecule = parse_molecule(content, output["name"] + ".xyz")
                except (OSError, ValueError) as exc:
                    raise ApiError("结果文件读取失败", 404) from exc
                self._json(
                    200,
                    {
                        "ok": True,
                        "name": output["name"],
                        "path": output["path"],
                        "content": content,
                        "molecule": molecule.to_dict(),
                    },
                )
                return
            self._json(200, {"ok": True, "job": job.public()})
            return
        if path in ("/", "/index.html"):
            self._serve_static("index.html")
            return
        if path == "/favicon.svg":
            self._serve_static("favicon.svg")
            return
        if path.startswith("/static/"):
            self._serve_static(path[len("/static/"):])
            return
        if path.startswith("/api/"):
            raise ApiError("接口不存在", 404)
        raise ApiError("页面不存在", 404)

    def _handle_post(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(parsed.path)
        payload = self._read_json()
        if path == "/api/molecule/parse":
            content = payload.get("content")
            filename = payload.get("filename") or "molecule.xyz"
            if not isinstance(content, str) or not content.strip():
                raise ApiError("请提供要解析的分子文件内容")
            molecule = parse_molecule(content, str(filename))
            self._json(
                200,
                {
                    "ok": True,
                    "molecule": molecule.to_dict(),
                    "notes": ["XYZ 文件中没有显式的键信息，已根据原子间距离推断成键。"],
                },
            )
            return
        if path == "/api/substituent/parse":
            content = payload.get("content")
            filename = payload.get("filename") or "substituent.lme"
            if not isinstance(content, str) or not content.strip():
                raise ApiError("请提供要解析的取代基文件内容")
            sub = parse_substituent(content, str(filename))
            self._json(
                200,
                {
                    "ok": True,
                    "substituent": sub.to_dict(),
                    "lme": substituent_to_lme_text(sub),
                },
            )
            return
        if path == "/api/preview":
            raw_molecule = payload.get("molecule")
            if not isinstance(raw_molecule, dict):
                raise ApiError("缺少要预览的分子")
            molecule = Molecule.from_dict(raw_molecule)
            steps = payload.get("steps") or []
            if not isinstance(steps, list):
                raise ApiError("预览步骤格式错误")
            raw_custom = payload.get("customLibrary") or []
            library = combined_library(raw_custom if isinstance(raw_custom, list) else [])
            result = preview_substitutions(molecule, steps, library)
            self._json(200, {"ok": True, "molecule": result.to_dict()})
            return
        if path == "/api/export":
            project = build_project(payload)
            data = project_zip(project)
            filename = f"{project.slug}.zip"
            self._send_bytes(
                200,
                data,
                "application/zip",
                {
                    "Content-Disposition": f'attachment; filename="{filename}"',
                    "Cache-Control": "no-store",
                },
            )
            return
        if path == "/api/workflow":
            project = build_project(payload)
            workflow = generate_workflow(project)
            rendered = yaml.safe_dump(
                workflow,
                sort_keys=False,
                allow_unicode=True,
                default_flow_style=False,
            )
            self._json(
                200,
                {
                    "ok": True,
                    "workflow": rendered,
                    "manifest": project_manifest(project),
                    "slug": project.slug,
                    "combinationCount": project.combination_count,
                },
            )
            return
        if path == "/api/runner/check":
            requested = payload.get("path")
            if not isinstance(requested, str) or not requested.strip():
                raise ApiError("请填写 lmers 可执行文件路径")
            self._json(200, {"ok": True, "runner": detect_lmers(requested.strip()).to_dict()})
            return
        if path == "/api/jobs":
            raw_project = payload.get("project")
            if not isinstance(raw_project, dict):
                raise ApiError("缺少作业项目数据")
            project = build_project(raw_project)
            requested_runner = payload.get("runnerPath")
            runner = resolve_runner_path(
                str(requested_runner) if requested_runner else None,
                self.server.state.lmers,
            )
            job = self.server.state.manager.create(project, runner)
            self._json(201, {"ok": True, "job": job.public()})
            return
        match = JOB_ROUTE.fullmatch(path)
        if match and match.group(2) == "cancel":
            try:
                job = self.server.state.manager.cancel(match.group(1))
            except KeyError as exc:
                raise ApiError("找不到该运行任务", 404) from exc
            self._json(200, {"ok": True, "job": job.public()})
            return
        raise ApiError("接口不存在", 404)

    def _serve_static(self, relative: str) -> None:
        if not relative or "\x00" in relative:
            raise ApiError("资源不存在", 404)
        try:
            candidate = (STATIC_DIR / relative).resolve()
            candidate.relative_to(STATIC_DIR.resolve())
        except (OSError, ValueError):
            raise ApiError("资源不存在", 404)
        if not candidate.is_file():
            raise ApiError("资源不存在", 404)
        content_type = MIME_TYPES.get(candidate.suffix.lower()) or mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        cache = "no-cache" if relative in ("index.html", "app.js", "styles.css") else "public, max-age=3600"
        try:
            body = candidate.read_bytes()
        except OSError as exc:
            raise ApiError("资源读取失败", 500) from exc
        self._send_bytes(200, body, content_type, {"Cache-Control": cache})


def create_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    lmers: str | None = None,
    quiet: bool = False,
) -> StudioServer:
    """Create the local HTTP server.  Port 0 lets the OS pick a free port."""
    state = AppState(lmers=lmers)
    return StudioServer((host, port), state, quiet=quiet)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="lme-studio",
        description="LME Studio — 可视化地规划 LME 分子取代基替换、导出工作流并查看三维结果。",
    )
    parser.add_argument("--lmers", default=None, help="lmers / lmers.exe 的路径；不填写时自动检测")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址（默认仅本机 127.0.0.1）")
    parser.add_argument("--port", type=int, default=8765, help="监听端口（默认 8765；被占用时自动尝试后续端口）")
    parser.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    parser.add_argument("--quiet", action="store_true", help="不输出每个 HTTP 请求的调试日志")
    parser.add_argument("--version", action="version", version=f"LME Studio {__version__}")
    args = parser.parse_args(argv)
    if not (0 <= args.port <= 65535):
        parser.error("端口必须在 0 到 65535 之间")
    logging.basicConfig(level=logging.WARNING if args.quiet else logging.INFO, format="%(message)s")
    LOGGER.setLevel(logging.WARNING if args.quiet else logging.INFO)

    server: StudioServer | None = None
    last_error: OSError | None = None
    candidates = [args.port] if args.port == 0 else list(range(args.port, min(args.port + 11, 65536)))
    for candidate in candidates:
        try:
            server = create_server(args.host, candidate, args.lmers, quiet=args.quiet)
            break
        except OSError as exc:
            last_error = exc
            if exc.errno not in (errno.EADDRINUSE, 10048, 98):
                raise
    if server is None:
        print(f"无法绑定端口 {args.port}：{last_error}", file=sys.stderr)
        return 1

    actual_port = server.server_address[1]
    display_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    url = f"http://{display_host}:{actual_port}/"
    info = server.state.runner_info()
    print("LME Studio " + __version__)
    print(f"  URL:    {url}")
    if info["available"]:
        print(f"  LME:    {info['path']}  ({info['source']})")
    else:
        print("  LME:    未自动找到；仍可预览与导出工作流，运行与结果查看需要指定 lmers 路径。")
    print("  按 Ctrl+C 停止服务。")
    if not args.no_browser:
        threading.Timer(0.35, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止 LME Studio。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
