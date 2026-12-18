"""Locate the native LME executable and manage local workflow jobs."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .workflow import Project, ProjectError, project_files, project_zip


@dataclass
class RunnerInfo:
    available: bool
    path: str | None
    source: str
    message: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "available": self.available,
            "path": self.path,
            "source": self.source,
            "message": self.message,
        }


def _resolve_file(candidate: str | Path | None) -> Path | None:
    if not candidate:
        return None
    path = Path(os.path.expandvars(os.path.expanduser(str(candidate)))).expanduser()
    if path.is_dir():
        for name in ("lmers.exe", "lmers"):
            nested = path / name
            if nested.is_file():
                return nested.resolve()
        return None
    return path.resolve() if path.is_file() else None


def detect_lmers(explicit: str | None = None) -> RunnerInfo:
    """Find an LME executable from an explicit path, env, PATH or common folders."""
    if explicit:
        path = _resolve_file(explicit)
        if path:
            return RunnerInfo(True, str(path), "argument", "已配置 LME 可执行文件")
        return RunnerInfo(False, None, "argument", f"找不到指定的 LME 可执行文件：{explicit}")

    environment = os.environ.get("LMERS_BIN")
    if environment:
        path = _resolve_file(environment)
        if path:
            return RunnerInfo(True, str(path), "environment", "已从 LMERS_BIN 找到 LME")

    on_path = shutil.which("lmers")
    if on_path:
        return RunnerInfo(True, str(Path(on_path).resolve()), "PATH", "已从 PATH 找到 LME")

    candidates: list[Path] = []
    if os.name == "nt":
        local = os.environ.get("LOCALAPPDATA")
        if local:
            candidates += [
                Path(local) / "Programs" / "LME" / "lmers.exe",
                Path(local) / "LME" / "lmers.exe",
            ]
        candidates += [Path("C:/LME/lmers.exe"), Path("C:/Program Files/LME/lmers.exe")]
    else:
        candidates += [Path("/usr/local/bin/lmers"), Path("/usr/bin/lmers")]
    for candidate in candidates:
        if candidate.is_file():
            return RunnerInfo(True, str(candidate.resolve()), "common-location", "已在常用安装位置找到 LME")
    return RunnerInfo(
        False,
        None,
        "none",
        "未找到 lmers。可安装 LME 并加入 PATH，也可以在运行面板中手动指定 lmers.exe 的路径。",
    )


def resolve_runner_path(requested: str | None, fallback: str | None = None) -> Path:
    candidate = requested or fallback
    path = _resolve_file(candidate)
    if path is None:
        raise RunnerError("找不到 lmers 可执行文件。请填写正确的 lmers.exe / lmers 路径，或将其加入 PATH。")
    return path


class RunnerError(RuntimeError):
    pass


@dataclass
class Job:
    id: str
    directory: Path
    project: Project
    status: str = "queued"
    log: list[str] = field(default_factory=list)
    outputs: list[dict[str, Any]] = field(default_factory=list)
    returncode: int | None = None
    error: str | None = None
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    started_at: str | None = None
    finished_at: str | None = None
    process: subprocess.Popen[str] | None = field(default=None, repr=False)
    cancel_requested: bool = False
    _lock: threading.RLock = field(default_factory=threading.RLock, repr=False)

    def public(self) -> dict[str, Any]:
        with self._lock:
            log_text = "".join(self.log)
            if len(log_text) > 80_000:
                log_text = log_text[-80_000:]
            return {
                "id": self.id,
                "projectName": self.project.name,
                "status": self.status,
                "log": log_text,
                "outputs": list(self.outputs),
                "returncode": self.returncode,
                "error": self.error,
                "createdAt": self.created_at,
                "startedAt": self.started_at,
                "finishedAt": self.finished_at,
                "combinationCount": self.project.combination_count,
                "exportStructures": self.project.export_structures,
            }


class JobManager:
    """Runs LME in isolated temporary directories and exposes their state."""

    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.RLock()

    def get(self, job_id: str) -> Job:
        with self._lock:
            job = self._jobs.get(job_id)
        if job is None:
            raise KeyError(job_id)
        return job

    def create(
        self,
        project: Project,
        runner: str | Path,
        command_prefix: list[str] | None = None,
    ) -> Job:
        runner_path = Path(runner)
        if command_prefix is None and not runner_path.is_file():
            raise RunnerError(f"找不到 LME 可执行文件：{runner}")
        job_id = uuid.uuid4().hex[:12]
        directory = _new_job_directory(job_id)
        job = Job(id=job_id, directory=directory, project=project, status="queued")
        with self._lock:
            self._jobs[job_id] = job
        thread = threading.Thread(
            target=self._run,
            args=(job, [str(runner_path), "-i", "workflow.inp.yaml"] if command_prefix is None else command_prefix),
            daemon=True,
            name=f"lme-job-{job_id}",
        )
        thread.start()
        return job

    def _log(self, job: Job, message: str) -> None:
        with job._lock:
            job.log.append(message)
            if len(job.log) > 2_000:
                job.log = job.log[-1_500:]

    def _run(self, job: Job, command: list[str]) -> None:
        try:
            job.directory.mkdir(parents=True, exist_ok=True)
            for relative, text in project_files(job.project).items():
                path = job.directory / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding="utf-8")
            with job._lock:
                job.status = "running"
                job.started_at = datetime.now(timezone.utc).isoformat()
            self._log(job, "$ " + " ".join(command) + "\n")
            creation_flags = 0
            if os.name == "nt":
                creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            process = subprocess.Popen(
                command,
                cwd=job.directory,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=creation_flags,
            )
            with job._lock:
                job.process = process
                if job.cancel_requested:
                    process.terminate()
            assert process.stdout is not None
            for line in iter(process.stdout.readline, ""):
                self._log(job, line)
            returncode = process.wait()
            job.stdout = None  # type: ignore[attr-defined]
            # Collect results before publishing a terminal status so a client
            # that reacts to "succeeded" can immediately preview every output.
            if returncode == 0 and not job.cancel_requested:
                self._collect_outputs(job)
            with job._lock:
                job.returncode = returncode
                job.process = None
                job.finished_at = datetime.now(timezone.utc).isoformat()
                if job.cancel_requested:
                    job.status = "cancelled"
                    job.error = "作业已取消"
                elif returncode == 0:
                    job.status = "succeeded"
                else:
                    job.status = "failed"
                    job.error = f"LME 退出码为 {returncode}，请查看日志定位问题。"
            try:
                (job.directory / "run.log").write_text("".join(job.log), encoding="utf-8")
            except OSError:
                pass
        except FileNotFoundError as exc:
            with job._lock:
                job.status = "failed"
                job.error = f"无法启动 LME：{exc}"
                job.finished_at = datetime.now(timezone.utc).isoformat()
            self._log(job, f"ERROR: {exc}\n")
        except Exception as exc:  # keep the thread alive to report every failure
            with job._lock:
                job.status = "failed"
                job.error = str(exc) or exc.__class__.__name__
                job.finished_at = datetime.now(timezone.utc).isoformat()
                job.process = None
            self._log(job, f"ERROR: {exc}\n")

    def _collect_outputs(self, job: Job) -> None:
        root = job.directory / "output"
        found: list[dict[str, Any]] = []
        if root.is_dir():
            for path in sorted(root.rglob("structure.xyz")):
                try:
                    relative = path.relative_to(job.directory).as_posix()
                    found.append(
                        {
                            "name": path.parent.name,
                            "path": relative,
                            "size": path.stat().st_size,
                        }
                    )
                except OSError:
                    continue
        with job._lock:
            job.outputs = found

    def cancel(self, job_id: str) -> Job:
        job = self.get(job_id)
        with job._lock:
            job.cancel_requested = True
            process = job.process
            if job.status in ("succeeded", "failed", "cancelled"):
                return job
            if process is not None:
                try:
                    process.terminate()
                except OSError:
                    pass
        return job

    def archive(self, job_id: str) -> tuple[bytes, str]:
        job = self.get(job_id)
        with job._lock:
            if job.status not in ("succeeded", "failed", "cancelled"):
                raise RunnerError("作业尚未结束，暂时不能下载结果。")
        # Ensure a run log exists even when the job failed before writing one.
        log_path = job.directory / "run.log"
        if not log_path.exists():
            try:
                log_path.write_text("".join(job.log), encoding="utf-8")
            except OSError:
                pass
        filename = f"{job.project.slug}-lme-results.zip"
        buffer = tempfile.SpooledTemporaryFile(max_size=20 * 1024 * 1024)
        try:
            with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for path in sorted(job.directory.rglob("*")):
                    if path.is_file():
                        archive.write(path, path.relative_to(job.directory).as_posix())
            buffer.seek(0)
            return buffer.read(), filename
        finally:
            buffer.close()


def _new_job_directory(job_id: str) -> Path:
    """Create a private, child-process-writable work directory.

    Python 3.13's ``tempfile.mkdtemp`` creates directories with a restrictive
    ACL on Windows.  When the Python process is elevated, that ACL can omit
    the normal user SID and LME then fails to create its output folders.  A
    regular directory under the per-user TEMP inherits the right ACLs, while
    keeping POSIX systems on ``mkdtemp``'s 0700 mode.
    """
    prefix = f"lme-studio-{job_id}-"
    if os.name != "nt":
        return Path(tempfile.mkdtemp(prefix=prefix))
    for _ in range(10):
        directory = Path(tempfile.gettempdir()) / f"{prefix}{uuid.uuid4().hex[:8]}"
        try:
            directory.mkdir(mode=0o777)
        except FileExistsError:
            continue
        return directory
    raise OSError("无法创建 LME 任务的临时目录")
