"""Build portable LME project folders (workflow YAML + XYZ + .lme library)."""

from __future__ import annotations

import io
import json
import math
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Mapping

import yaml

from .chemistry import Site, SubstitutionError, validate_sites
from .library import builtin_library, custom_from_payload
from .models import (
    Molecule,
    Substituent,
    molecule_to_xyz,
    slugify,
    substituent_to_lme_text,
)

MAX_COMBINATIONS = 10_000


class ProjectError(ValueError):
    """A user-facing validation error while preparing a project."""


@dataclass
class Project:
    name: str
    molecule: Molecule
    sites: list[Site]
    custom_library: list[Substituent] = field(default_factory=list)
    export_structures: bool = True

    @property
    def library(self) -> dict[str, Substituent]:
        library = dict(builtin_library())
        for sub in self.custom_library:
            library[sub.id] = sub
        return library

    @property
    def slug(self) -> str:
        return slugify(self.name) or "lme-project"

    @property
    def combination_count(self) -> int:
        total = 0
        if not self.sites:
            return 0
        for site in self.sites:
            total = max(1, total) * len(site.substituent_ids)
        return total

    def used_substituents(self) -> list[Substituent]:
        library = self.library
        used: list[str] = []
        for site in self.sites:
            for sub_id in site.substituent_ids:
                if sub_id not in used:
                    used.append(sub_id)
        return [library[sub_id] for sub_id in used]


def _as_site(raw: Any, index: int, library: Mapping[str, Substituent]) -> Site:
    if not isinstance(raw, Mapping):
        raise ProjectError(f"第 {index} 个位点格式错误")
    try:
        center = int(raw["center"])
        replace = int(raw["replace"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ProjectError(f"第 {index} 个位点缺少有效的中心原子或离去原子") from exc
    if center != raw["center"] or replace != raw["replace"]:
        raise ProjectError(f"第 {index} 个位点的原子索引必须是整数")
    raw_ids = raw.get("substituentIds", [])
    if not isinstance(raw_ids, list):
        raise ProjectError(f"第 {index} 个位点的取代基列表格式错误")
    sub_ids: list[str] = []
    for raw_id in raw_ids:
        sub_id = str(raw_id)
        if sub_id in sub_ids:
            continue
        if sub_id not in library:
            raise ProjectError(f"第 {index} 个位点选择了不存在的取代基：{sub_id}")
        sub_ids.append(sub_id)
    if not sub_ids:
        raise ProjectError(f"请为第 {index} 个位点至少选择一个取代基")
    return Site(center=center, replace=replace, substituent_ids=tuple(sub_ids))


def build_project(payload: Mapping[str, Any]) -> Project:
    """Validate a client payload and return a fully resolved project."""
    if not isinstance(payload, Mapping):
        raise ProjectError("项目数据格式错误")
    raw_molecule = payload.get("molecule")
    if not isinstance(raw_molecule, Mapping):
        raise ProjectError("请先载入一个分子")
    try:
        molecule = Molecule.from_dict(dict(raw_molecule))
    except (TypeError, ValueError) as exc:
        raise ProjectError(f"分子数据无效：{exc}") from exc
    if not molecule.atoms:
        raise ProjectError("分子不能为空")
    raw_custom = payload.get("customLibrary") or []
    if not isinstance(raw_custom, list):
        raise ProjectError("自定义取代基数据格式错误")
    try:
        custom = custom_from_payload(raw_custom)
    except ValueError as exc:
        raise ProjectError(str(exc)) from exc
    library = dict(builtin_library())
    for sub in custom:
        library[sub.id] = sub
    raw_sites = payload.get("sites")
    if not isinstance(raw_sites, list) or not raw_sites:
        raise ProjectError("请至少配置一个取代位点")
    sites = [_as_site(item, i, library) for i, item in enumerate(raw_sites, start=1)]
    try:
        validate_sites(molecule, sites)
    except SubstitutionError as exc:
        raise ProjectError(str(exc)) from exc
    name = str(payload.get("name") or "LME project").strip()[:80] or "LME project"
    export_structures = bool(payload.get("exportStructures", True))
    project = Project(
        name=name,
        molecule=molecule,
        sites=sites,
        custom_library=custom,
        export_structures=export_structures,
    )
    if project.combination_count > MAX_COMBINATIONS:
        raise ProjectError(
            f"组合数 {project.combination_count} 超过 {MAX_COMBINATIONS} 个的安全上限，请减少位点或取代基"
        )
    return project


def generate_workflow(project: Project) -> dict[str, Any]:
    """Return an LME workflow as a plain dictionary ready for YAML dumping."""
    layers: list[dict[str, Any]] = []
    id_map: dict[str, int] = {}
    groups: list[list[Any]] = []
    for index, site in enumerate(project.sites, start=1):
        center_key = f"site{index}_center"
        replace_key = f"site{index}_replace"
        group_key = f"site{index}_group"
        id_map[center_key] = site.center
        id_map[replace_key] = site.replace
        groups.append([group_key, [center_key, replace_key]])
    layers.append({"type": "IdMap", **id_map})
    layers.append({"type": "GroupMap", "groups": groups})

    steps: list[dict[str, Any]] = [
        {"name": "define_sites", "run": {"with": "AppendLayers", "layers": layers}}
    ]
    for index, site in enumerate(project.sites, start=1):
        steps.append(
            {
                "name": f"substitute_site_{index}",
                "run": {
                    "with": "Substituent",
                    "address": {
                        f"site{index}_group": [f"site{index}_center", f"site{index}_replace"]
                    },
                    "file_pattern": [
                        f"./substituents/{sub_id}.lme" for sub_id in site.substituent_ids
                    ],
                },
            }
        )
    if project.export_structures:
        steps.append(
            {
                "name": "export_xyz_structures",
                "run": {
                    "with": "Calculation",
                    "working_directory": "output",
                    "pre_format": {"format": "xyz", "openbabel": False},
                    "pre_filename": "structure.xyz",
                },
            }
        )
    return {"base": "molecule.xyz", "steps": steps}


def project_manifest(project: Project, generated_at: str | None = None) -> dict[str, Any]:
    library = project.library
    return {
        "generator": "LME Studio",
        "formatVersion": 1,
        "name": project.name,
        "createdAt": generated_at or datetime.now(timezone.utc).isoformat(),
        "source": {
            "title": project.molecule.title,
            "formula": project.molecule.formula,
            "atomCount": len(project.molecule.atoms),
            "bondCount": len(project.molecule.bonds),
        },
        "sites": [
            {
                "index": index,
                "center": site.center,
                "replace": site.replace,
                "substituents": [
                    {"id": sub_id, "name": library[sub_id].name, "formula": library[sub_id].formula}
                    for sub_id in site.substituent_ids
                ],
            }
            for index, site in enumerate(project.sites, start=1)
        ],
        "combinationCount": project.combination_count,
        "exportsStructures": project.export_structures,
        "command": "lmers -i workflow.inp.yaml",
    }


PROJECT_README = """LME Studio project
==================

Requirements
  * LME (`lmers`): https://github.com/Minglab-BUCT/LME
  * OpenBabel 3 may be needed by LME for some file formats.

Run from this folder
  lmers -i workflow.inp.yaml

Result files
  With "export_structures" enabled (the default), each generated structure is
  written to output/<combination>/structure.xyz.

Notes
  * Keep molecule.xyz, workflow.inp.yaml and the substituents/ folder together.
  * Each substitution site is an independent LME Substituent step, so the
    workflow explores the Cartesian product of all selected substituents.
  * Atom indices in the workflow refer to molecule.xyz (zero-based, matching LME).
  * See manifest.json for the exact site selections used to create this folder.
"""


def project_files(project: Project) -> dict[str, str]:
    """Return the full project folder as ``relative path -> UTF-8 text``."""
    workflow = generate_workflow(project)
    files: dict[str, str] = {
        "workflow.inp.yaml": yaml.safe_dump(
            workflow, sort_keys=False, allow_unicode=True, default_flow_style=False
        ),
        "molecule.xyz": molecule_to_xyz(project.molecule, "start"),
        "manifest.json": json.dumps(project_manifest(project), ensure_ascii=False, indent=2) + "\n",
        "README.txt": PROJECT_README,
    }
    for sub in project.used_substituents():
        files[f"substituents/{sub.id}.lme"] = substituent_to_lme_text(sub) + "\n"
    return files


def _safe_zip_name(name: str) -> str:
    # File names come from validated slugs, but keep this defensive.
    parts = [part for part in name.replace("\\", "/").split("/") if part not in ("", ".", "..")]
    return "/".join(parts)


def project_zip(project: Project, prefix: str | None = None) -> bytes:
    """Create an in-memory zip archive of the project folder."""
    root = _safe_zip_name(prefix or "")
    if root and not root.endswith("/"):
        root += "/"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, text in project_files(project).items():
            archive.writestr(root + _safe_zip_name(name), text.encode("utf-8"))
    return buffer.getvalue()


def combination_count(sites: list[Site]) -> int:
    total = 0
    for site in sites:
        total = max(1, total) * len(site.substituent_ids)
    return total if sites else 0
