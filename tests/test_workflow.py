import io
import zipfile

import pytest
import yaml

from lme_studio.library import custom_from_payload
from lme_studio.workflow import (
    MAX_COMBINATIONS,
    ProjectError,
    build_project,
    generate_workflow,
    project_files,
    project_manifest,
    project_zip,
)


def test_build_project_resolves_sites_and_counts(project_payload):
    project = build_project(project_payload)
    assert project.name == "Test Molecule"
    assert project.slug == "test-molecule"
    assert project.combination_count == 2
    assert [s.center for s in project.sites] == [6, 8]
    assert project.used_substituents()


def test_generate_workflow_is_valid_lme_yaml(project_payload):
    project = build_project(project_payload)
    workflow = generate_workflow(project)
    assert workflow["base"] == "molecule.xyz"
    names = [step["name"] for step in workflow["steps"]]
    assert names == [
        "define_sites",
        "substitute_site_1",
        "substitute_site_2",
        "export_xyz_structures",
    ]
    layers = workflow["steps"][0]["run"]["layers"]
    assert layers[0]["site1_center"] == 6
    assert layers[1]["groups"] == [
        ["site1_group", ["site1_center", "site1_replace"]],
        ["site2_group", ["site2_center", "site2_replace"]],
    ]
    assert workflow["steps"][1]["run"]["with"] == "Substituent"
    assert workflow["steps"][1]["run"]["file_pattern"] == [
        "./substituents/fluoro.lme",
        "./substituents/methyl.lme",
    ]
    export = workflow["steps"][-1]["run"]
    assert export["with"] == "Calculation"
    assert export["pre_format"]["format"] == "xyz"
    rendered = yaml.safe_dump(workflow, sort_keys=False, allow_unicode=True)
    assert yaml.safe_load(rendered) == workflow


def test_project_files_include_only_used_substituents(project_payload):
    project = build_project(project_payload)
    files = project_files(project)
    assert set(files) >= {
        "workflow.inp.yaml",
        "molecule.xyz",
        "manifest.json",
        "README.txt",
        "substituents/fluoro.lme",
        "substituents/methyl.lme",
        "substituents/hydroxyl.lme",
    }
    assert "substituents/ethyl.lme" not in files
    assert files["molecule.xyz"].splitlines()[0] == "20"
    manifest = project_manifest(project)
    assert manifest["combinationCount"] == 2
    assert manifest["source"]["formula"] == "C8H9NO2"
    assert manifest["sites"][0]["substituents"][0]["id"] == "fluoro"


def test_project_zip_is_reproducible_and_safe(project_payload):
    project = build_project(project_payload)
    archive = project_zip(project)
    with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
        assert set(zipped.namelist()) == set(project_files(project))
        assert zipped.read("workflow.inp.yaml").decode("utf-8").startswith("base:")
        # Defensive prefix handling must not allow an absolute/traversal path.
        prefixed = zipfile.ZipFile(io.BytesIO(project_zip(project, "../unsafe/")))
        assert all(not name.startswith("../") and "unsafe/../" not in name for name in prefixed.namelist())


def test_export_structures_can_be_disabled(project_payload):
    project_payload["exportStructures"] = False
    project = build_project(project_payload)
    workflow = generate_workflow(project)
    assert all(step["run"]["with"] != "Calculation" for step in workflow["steps"])
    assert project_manifest(project)["exportsStructures"] is False


def test_build_project_validation_errors(project_payload):
    with pytest.raises(ProjectError, match="至少配置一个"):
        build_project({**project_payload, "sites": []})
    with pytest.raises(ProjectError, match="至少选择"):
        build_project(
            {**project_payload, "sites": [{"center": 6, "replace": 16, "substituentIds": []}]}
        )
    with pytest.raises(ProjectError, match="不存在的取代基"):
        build_project(
            {
                **project_payload,
                "sites": [{"center": 6, "replace": 16, "substituentIds": ["nope"]}],
            }
        )
    with pytest.raises(ProjectError, match="必须通过化学键相连"):
        build_project(
            {
                **project_payload,
                "sites": [{"center": 0, "replace": 19, "substituentIds": ["fluoro"]}],
            }
        )


def test_combination_limit_is_enforced(project_payload, monkeypatch):
    import lme_studio.workflow as workflow_module

    assert MAX_COMBINATIONS == 10_000
    monkeypatch.setattr(workflow_module, "MAX_COMBINATIONS", 1)
    with pytest.raises(ProjectError, match="安全上限"):
        build_project(project_payload)


def test_custom_library_ids_are_deduplicated():
    raw = {
        "id": "methyl",
        "name": "My group",
        "atoms": [
            {"element": "H", "position": [0, 0, 0]},
            {"element": "C", "position": [1, 0, 0]},
            {"element": "H", "position": [1.5, 0.8, 0]},
        ],
        "bonds": [[0, 1, 1], [1, 2, 1]],
    }
    custom = custom_from_payload([raw])
    assert len(custom) == 1
    assert custom[0].id != "methyl"
    assert custom[0].category == "Custom"
