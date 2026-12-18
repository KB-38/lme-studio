"""Fast, dependency-free substituent preview.

This mirrors the atom-level geometry transform performed by LME's
``Substituent`` runner: align the selected bond with +X, turn the leaving atom
into the substituent's attachment atom, and copy the substituent's remaining
atoms and bonds.  It is a preview aid only; LME remains the source of truth.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Iterable, Mapping

from .models import Atom, Bond, Molecule, Substituent


class SubstitutionError(ValueError):
    """A user-correctable problem with a substitution site."""


@dataclass(frozen=True)
class Site:
    center: int
    replace: int
    substituent_ids: tuple[str, ...] = ()


def _normalize(vector: tuple[float, float, float]) -> tuple[float, float, float]:
    length = math.sqrt(sum(component * component for component in vector))
    if length < 1e-10:
        raise SubstitutionError("中心原子与离去原子不能重合")
    return tuple(component / length for component in vector)  # type: ignore[return-value]


def _cross(a: tuple[float, float, float], b: tuple[float, float, float]) -> tuple[float, float, float]:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def _dot(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _rotation_to_x(vector: tuple[float, float, float]) -> tuple[tuple[float, float, float], float, float]:
    """Return (axis, sin(angle), cos(angle)) rotating ``vector`` onto +X."""
    source = _normalize(vector)
    target = (1.0, 0.0, 0.0)
    cross = _cross(source, target)
    sin_angle = math.sqrt(_dot(cross, cross))
    cos_angle = _dot(source, target)
    if sin_angle < 1e-10:
        if cos_angle > 0:
            return (0.0, 0.0, 1.0), 0.0, 1.0
        # A 180-degree turn about an axis perpendicular to the source vector.
        helper = (0.0, 1.0, 0.0) if abs(source[1]) < 0.9 else (0.0, 0.0, 1.0)
        axis = _normalize(_cross(source, helper))
        return axis, 0.0, -1.0
    return _normalize(cross), sin_angle, cos_angle


def _rotate(
    point: tuple[float, float, float],
    axis: tuple[float, float, float],
    sin_angle: float,
    cos_angle: float,
) -> tuple[float, float, float]:
    if sin_angle == 0.0 and cos_angle == 1.0:
        return point
    cross = _cross(axis, point)
    projection = _dot(axis, point) * (1.0 - cos_angle)
    return tuple(
        point[i] * cos_angle + cross[i] * sin_angle + axis[i] * projection
        for i in range(3)
    )  # type: ignore[return-value]


def validate_site(molecule: Molecule, center: Any, replace: Any) -> tuple[int, int]:
    if isinstance(center, bool) or isinstance(replace, bool):
        raise SubstitutionError("原子索引必须是整数")
    try:
        center_index = int(center)
        replace_index = int(replace)
    except (TypeError, ValueError) as exc:
        raise SubstitutionError("请同时选择中心原子和离去原子") from exc
    if center_index != center or replace_index != replace:
        raise SubstitutionError("原子索引必须是整数")
    count = len(molecule.atoms)
    if not (0 <= center_index < count) or not (0 <= replace_index < count):
        raise SubstitutionError("原子索引超出分子范围")
    if center_index == replace_index:
        raise SubstitutionError("中心原子与离去原子不能相同")
    if not molecule.bonded(center_index, replace_index):
        raise SubstitutionError("中心原子与离去原子必须通过化学键相连")
    return center_index, replace_index


def validate_sites(molecule: Molecule, sites: Iterable[Site]) -> None:
    site_list = list(sites)
    centers: set[int] = set()
    replacements: set[int] = set()
    for site in site_list:
        center, replace = validate_site(molecule, site.center, site.replace)
        if center in centers:
            raise SubstitutionError(f"中心原子 {center} 被多个位点重复使用")
        if replace in replacements:
            raise SubstitutionError(f"离去原子 {replace} 被多个位点重复使用")
        centers.add(center)
        replacements.add(replace)
    overlap = centers & replacements
    if overlap:
        sample = sorted(overlap)[0]
        raise SubstitutionError(f"原子 {sample} 同时被用作中心原子和离去原子，请拆分或调整位点")


def substitute(
    molecule: Molecule,
    center: int,
    replace: int,
    substituent: Substituent,
) -> Molecule:
    """Return one substituted conformation using LME's substituent geometry rules."""
    center, replace = validate_site(molecule, center, replace)
    center_atom = molecule.atoms[center]
    replace_atom = molecule.atoms[replace]
    direction = (
        replace_atom.x - center_atom.x,
        replace_atom.y - center_atom.y,
        replace_atom.z - center_atom.z,
    )
    axis, sin_angle, cos_angle = _rotation_to_x(direction)
    origin = (center_atom.x, center_atom.y, center_atom.z)

    atoms: list[Atom] = []
    for index, atom in enumerate(molecule.atoms):
        relative = (atom.x - origin[0], atom.y - origin[1], atom.z - origin[2])
        rotated = _rotate(relative, axis, sin_angle, cos_angle)
        # LME lays the substituent down in the aligned frame: index 1 of the
        # substituent replaces the leaving atom and sits at its own +X position.
        if index == replace:
            attachment = substituent.atoms[1]
            atoms.append(
                Atom(
                    attachment.element,
                    attachment.x,
                    attachment.y,
                    attachment.z,
                    attachment.formal_charge,
                )
            )
        else:
            atoms.append(Atom(atom.element, rotated[0], rotated[1], rotated[2], atom.formal_charge))

    old_count = len(atoms)
    new_index = {sub_index: old_count + sub_index - 2 for sub_index in range(2, len(substituent.atoms))}
    for atom in substituent.atoms[2:]:
        atoms.append(Atom(atom.element, atom.x, atom.y, atom.z, atom.formal_charge))

    bonds = [Bond(bond.a, bond.b, bond.order) for bond in molecule.bonds]
    seen = {(bond.a, bond.b) for bond in bonds}
    for bond in substituent.bonds:
        a, b = bond.a, bond.b
        if a == 0 or b == 0:
            continue
        if a == 1:
            mapped_a, mapped_b = replace, new_index[b]
        elif b == 1:
            mapped_a, mapped_b = new_index[a], replace
        else:
            mapped_a, mapped_b = new_index[a], new_index[b]
        pair = (min(mapped_a, mapped_b), max(mapped_a, mapped_b))
        if pair not in seen:
            bonds.append(Bond(pair[0], pair[1], bond.order))
            seen.add(pair)

    return Molecule(
        atoms=atoms,
        bonds=bonds,
        title=f"{molecule.title or 'molecule'}_{substituent.id or substituent.name}",
    )


def preview_substitutions(
    molecule: Molecule,
    steps: Iterable[Mapping[str, Any]],
    library: Mapping[str, Substituent],
) -> Molecule:
    """Apply a sequence of ``{center, replace, substituentId}`` steps to a copy."""
    current = Molecule(
        atoms=[Atom(a.element, a.x, a.y, a.z, a.formal_charge) for a in molecule.atoms],
        bonds=[Bond(b.a, b.b, b.order) for b in molecule.bonds],
        title=molecule.title,
    )
    for step in steps:
        try:
            center = int(step["center"])
            replace = int(step["replace"])
            substituent_id = str(step["substituentId"])
        except (KeyError, TypeError, ValueError) as exc:
            raise SubstitutionError("预览步骤格式不完整") from exc
        if substituent_id not in library:
            raise SubstitutionError(f"找不到取代基：{substituent_id}")
        # The replacement uses original atom indices; later sites must not
        # address atoms appended by an earlier substitution.
        if not (0 <= replace < len(molecule.atoms)) or not (0 <= center < len(molecule.atoms)):
            raise SubstitutionError("取代步骤只能使用原始分子的原子索引")
        current = substitute(current, center, replace, library[substituent_id])
    return current
