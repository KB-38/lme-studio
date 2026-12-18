import shutil
import sys
import time
import zipfile

import pytest

from lme_studio.runner import JobManager, RunnerError
from lme_studio.workflow import build_project


def wait_for(predicate, timeout=20.0, interval=0.05):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(interval)
    raise AssertionError("condition was not met before the timeout")


def wait_terminal(job, timeout=20.0):
    wait_for(lambda: job.status in ("succeeded", "failed", "cancelled"), timeout)


def create_with_script(manager, project, script):
    job = manager.create(project, "unused-runner", command_prefix=[sys.executable, "-c", script])
    return job


def test_job_success_collects_outputs_before_terminal_state(project_payload, tmp_path):
    project = build_project(project_payload)
    manager = JobManager()
    script = "\n".join(
        [
            "from pathlib import Path",
            "print('fake LME started', flush=True)",
            "target = Path('output') / 'site1_combo1'",
            "target.mkdir(parents=True, exist_ok=True)",
            "(target / 'structure.xyz').write_text('3\\nwater\\nO 0 0 0\\nH 0 0 0.96\\nH 0.9 0 0.1\\n', encoding='utf-8')",
        ]
    )
    job = create_with_script(manager, project, script)
    try:
        wait_terminal(job)
        assert job.status == "succeeded"
        assert not job.error
        assert job.returncode == 0
        # The manager must publish outputs in the same update as "succeeded".
        assert [item["path"] for item in job.outputs] == ["output/site1_combo1/structure.xyz"]
        assert job.outputs[0]["size"] > 0
        assert "fake LME started" in "".join(job.log)
        assert job.public()["status"] == "succeeded"
        wait_for(lambda: (job.directory / "run.log").exists())
        data, filename = manager.archive(job.id)
        assert filename == "test-molecule-lme-results.zip"
        import io

        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = set(archive.namelist())
            assert {"workflow.inp.yaml", "molecule.xyz", "run.log"} <= names
            assert "output/site1_combo1/structure.xyz" in names
    finally:
        shutil.rmtree(job.directory, ignore_errors=True)


def test_job_failure_reports_exit_code_and_empty_outputs(project_payload):
    project = build_project(project_payload)
    manager = JobManager()
    job = create_with_script(manager, project, "print('boom', flush=True); raise SystemExit(3)")
    try:
        wait_terminal(job)
        assert job.status == "failed"
        assert "退出码为 3" in job.error
        assert job.returncode == 3
        assert job.outputs == []
        assert "boom" in "".join(job.log)
    finally:
        shutil.rmtree(job.directory, ignore_errors=True)


def test_job_can_be_cancelled_while_running(project_payload):
    project = build_project(project_payload)
    manager = JobManager()
    script = "\n".join(
        [
            "from pathlib import Path",
            "Path('started.txt').write_text('yes', encoding='utf-8')",
            "print('waiting forever', flush=True)",
            "import time; time.sleep(30)",
        ]
    )
    job = create_with_script(manager, project, script)
    try:
        wait_for(lambda: (job.directory / "started.txt").exists(), timeout=20)
        manager.cancel(job.id)
        wait_terminal(job, timeout=20)
        assert job.status == "cancelled"
        assert job.error == "作业已取消"
        assert job.returncode is not None
    finally:
        shutil.rmtree(job.directory, ignore_errors=True)


def test_archive_rejects_unknown_job(project_payload):
    project = build_project(project_payload)
    manager = JobManager()
    with pytest.raises(KeyError):
        manager.archive("missing")


def test_create_rejects_missing_runner(project_payload, tmp_path):
    project = build_project(project_payload)
    manager = JobManager()
    with pytest.raises(RunnerError, match="找不到 LME"):
        manager.create(project, tmp_path / "does-not-exist.exe")
