"""Molecular data models and file readers used by LME Studio.

The module deliberately has no chemistry-toolkit dependency.  XYZ files get
connectivity inferred from covalent radii; LME JSON/YAML files are read using
their native bond matrix (or the compact bond-list form used by the UI).
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

import yaml

ELEMENTS = (
    "",
    "H", "He", "Li", "Be", "B", "C", "N", "O", "F", "Ne",
    "Na", "Mg", "Al", "Si", "P", "S", "Cl", "Ar", "K", "Ca",
    "Sc", "Ti", "V", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
    "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Y", "Zr",
    "Nb", "Mo", "Tc", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
    "Sb", "Te", "I", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd",
    "Pm", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb",
    "Lu", "Hf", "Ta", "W", "Re", "Os", "Ir", "Pt", "Au", "Hg",
    "Tl", "Pb", "Bi", "Po", "At", "Rn", "Fr", "Ra", "Ac", "Th",
    "Pa", "U", "Np", "Pu", "Am", "Cm", "Bk", "Cf", "Es", "Fm",
    "Md", "No", "Lr", "Rf", "Db", "Sg", "Bh", "Hs", "Mt", "Ds",
    "Rg", "Cn", "Nh", "Fl", "Mc", "Lv", "Ts", "Og",
)
SYMBOL_TO_NUMBER = {symbol: number for number, symbol in enumerate(ELEMENTS) if symbol}

# Single-bond covalent radii in angstrom (fallback 1.4 for unusual elements).
COVALENT_RADII = {
    "H": 0.31, "He": 0.28, "Li": 1.28, "Be": 0.96, "B": 0.84, "C": 0.76,
    "N": 0.71, "O": 0.66, "F": 0.57, "Ne": 0.58, "Na": 1.66, "Mg": 1.41,
    "Al": 1.21, "Si": 1.11, "P": 1.07, "S": 1.05, "Cl": 1.02, "Ar": 1.06,
    "K": 2.03, "Ca": 1.76, "Sc": 1.70, "Ti": 1.60, "V": 1.53, "Cr": 1.39,
    "Mn": 1.39, "Fe": 1.32, "Co": 1.26, "Ni": 1.24, "Cu": 1.32, "Zn": 1.22,
    "Ga": 1.22, "Ge": 1.20, "As": 1.19, "Se": 1.20, "Br": 1.20, "Kr": 1.16,
    "Rb": 2.20, "Sr": 1.95, "Y": 1.90, "Zr": 1.75, "Nb": 1.64, "Mo": 1.54,
    "Tc": 1.47, "Ru": 1.46, "Rh": 1.42, "Pd": 1.39, "Ag": 1.45, "Cd": 1.44,
    "In": 1.42, "Sn": 1.39, "Sb": 1.39, "Te": 1.38, "I": 1.39, "Xe": 1.40,
    "Cs": 2.44, "Ba": 2.15, "La": 2.07, "Ce": 2.04, "Pr": 2.03, "Nd": 2.01,
    "Pm": 1.99, "Sm": 1.98, "Eu": 1.98, "Gd": 1.96, "Tb": 1.94, "Dy": 1.92,
    "Ho": 1.92, "Er": 1.89, "Tm": 1.90, "Yb": 1.87, "Lu": 1.87, "Hf": 1.75,
    "Ta": 1.70, "W": 1.62, "Re": 1.51, "Os": 1.44, "Ir": 1.41, "Pt": 1.36,
    "Au": 1.36, "Hg": 1.32, "Tl": 1.45, "Pb": 1.46, "Bi": 1.48, "Po": 1.40,
    "At": 1.50, "Rn": 1.50,
}


def element_symbol(value: Any) -> str:
    """Return a canonical element symbol from an atomic number or symbol."""
    if isinstance(value, bool):
        raise ValueError("元素不能是布尔值")
    if isinstance(value, (int, float)):
        number = int(value)
        if number < 1 or number >= len(ELEMENTS):
            raise ValueError(f"无效的原子序数：{value}")
        return ELEMENTS[number]
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned.isdigit():
            return element_symbol(int(cleaned))
        for candidate in (cleaned, cleaned.capitalize(), cleaned.title()):
            if candidate in SYMBOL_TO_NUMBER:
                return candidate
    raise ValueError(f"无法识别的元素：{value!r}")


def atomic_number(symbol: str) -> int:
    try:
        return SYMBOL_TO_NUMBER[element_symbol(symbol)]
    except KeyError as exc:
        raise ValueError(f"无法识别的元素：{symbol!r}") from exc


@dataclass
class Atom:
    element: str
    x: float
    y: float
    z: float
    formal_charge: float = 0.0

    @property
    def position(self) -> tuple[float, float, float]:
        return (self.x, self.y, self.z)

    def shifted(self, dx: float, dy: float, dz: float) -> "Atom":
        return Atom(self.element, self.x + dx, self.y + dy, self.z + dz, self.formal_charge)

    def to_dict(self) -> dict[str, Any]:
        return {
            "element": self.element,
            "x": round(self.x, 5),
            "y": round(self.y, 5),
            "z": round(self.z, 5),
            "formal_charge": self.formal_charge,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Atom":
        if not isinstance(data, dict):
            raise ValueError("原子数据必须是对象")
        if "x" in data:
            x, y, z = (float(data.get(key, 0.0)) for key in ("x", "y", "z"))
        else:
            position = data.get("position") or data.get("xyz")
            if not isinstance(position, (list, tuple)) or len(position) < 3:
                raise ValueError("原子缺少三维坐标")
            x, y, z = (float(position[i]) for i in range(3))
        if not all(math.isfinite(v) for v in (x, y, z)):
            raise ValueError("原子坐标必须是有限数值")
        return cls(
            element=element_symbol(data.get("element")),
            x=x,
            y=y,
            z=z,
            formal_charge=float(data.get("formal_charge", 0.0) or 0.0),
        )


@dataclass
class Bond:
    a: int
    b: int
    order: float = 1.0

    def __post_init__(self) -> None:
        if self.a == self.b:
            raise ValueError("键的两端不能是同一个原子")
        if self.a > self.b:
            self.a, self.b = self.b, self.a
        order = float(self.order)
        if not math.isfinite(order) or order <= 0:
            raise ValueError("键级必须为正数")
        self.order = order

    def to_list(self) -> list[Any]:
        return [self.a, self.b, round(self.order, 3)]


@dataclass
class Molecule:
    atoms: list[Atom]
    bonds: list[Bond] = field(default_factory=list)
    title: str = ""

    def __post_init__(self) -> None:
        count = len(self.atoms)
        for index, atom in enumerate(self.atoms):
            if not isinstance(atom, Atom):
                self.atoms[index] = Atom.from_dict(atom)  # type: ignore[arg-type]
        for bond in self.bonds:
            if not isinstance(bond, Bond):
                raise ValueError("键必须使用 Bond 对象")
            if not (0 <= bond.a < count and 0 <= bond.b < count):
                raise ValueError(f"键 {bond.a}-{bond.b} 超出原子范围")
        if len({(b.a, b.b) for b in self.bonds}) != len(self.bonds):
            raise ValueError("存在重复的键")

    @property
    def formula(self) -> str:
        return formula_for_atoms(self.atoms)

    def adjacency(self) -> dict[int, list[tuple[int, float]]]:
        graph: dict[int, list[tuple[int, float]]] = {i: [] for i in range(len(self.atoms))}
        for bond in self.bonds:
            graph[bond.a].append((bond.b, bond.order))
            graph[bond.b].append((bond.a, bond.order))
        return graph

    def bonded(self, a: int, b: int) -> bool:
        return any((bond.a == a and bond.b == b) or (bond.a == b and bond.b == a) for bond in self.bonds)

    def to_dict(self) -> dict[str, Any]:
        return {
            "title": self.title,
            "formula": self.formula,
            "atom_count": len(self.atoms),
            "atoms": [atom.to_dict() for atom in self.atoms],
            "bonds": [bond.to_list() for bond in self.bonds],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Molecule":
        if not isinstance(data, dict):
            raise ValueError("分子数据必须是对象")
        raw_atoms = data.get("atoms")
        if not isinstance(raw_atoms, list) or not raw_atoms:
            raise ValueError("分子没有原子")
        atoms = [Atom.from_dict(item) for item in raw_atoms]
        bonds: list[Bond] = []
        raw_bonds = data.get("bonds", [])
        if raw_bonds is None:
            raw_bonds = []
        for item in raw_bonds:
            if isinstance(item, dict):
                bonds.append(Bond(int(item["a"]), int(item["b"]), float(item.get("order", 1.0))))
            elif isinstance(item, (list, tuple)) and len(item) >= 2:
                bonds.append(Bond(int(item[0]), int(item[1]), float(item[2]) if len(item) > 2 else 1.0))
            else:
                raise ValueError("无法识别的键数据")
        return cls(atoms=atoms, bonds=bonds, title=str(data.get("title", "") or ""))


@dataclass
class Substituent(Molecule):
    """An LME substituent: atom 0 is the dummy atom, atom 1 the attachment atom."""

    id: str = ""
    name: str = ""
    formula: str = ""
    category: str = "Custom"
    description: str = ""

    def __post_init__(self) -> None:
        super().__post_init__()
        if len(self.atoms) < 2:
            raise ValueError("取代基至少需要两个原子（虚拟原子 + 连接原子）")
        if not self.bonded(0, 1):
            raise ValueError("取代基的第 0 与第 1 个原子必须相连")
        if not self.name:
            self.name = self.id or "substituent"
        if not self.formula:
            self.formula = formula_for_atoms(self.atoms[1:])

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "formula": self.formula,
            "category": self.category,
            "description": self.description,
            "title": self.title,
            "atoms": [atom.to_dict() for atom in self.atoms],
            "bonds": [bond.to_list() for bond in self.bonds],
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Substituent":
        base = Molecule.from_dict(data)
        return cls(
            atoms=base.atoms,
            bonds=base.bonds,
            title=base.title,
            id=str(data.get("id", "") or ""),
            name=str(data.get("name", "") or ""),
            formula=str(data.get("formula", "") or ""),
            category=str(data.get("category", "Custom") or "Custom"),
            description=str(data.get("description", "") or ""),
        )


def formula_for_atoms(atoms: Iterable[Atom]) -> str:
    counts = Counter(atom.element for atom in atoms)
    if not counts:
        return ""
    order: list[str] = []
    if "C" in counts:
        order.append("C")
        if "H" in counts:
            order.append("H")
    order.extend(sorted(symbol for symbol in counts if symbol not in order))
    parts: list[str] = []
    for symbol in order:
        count = counts[symbol]
        parts.append(symbol if count == 1 else f"{symbol}{count}")
    return "".join(parts)


def infer_bonds(atoms: list[Atom]) -> list[Bond]:
    """Infer single bonds from interatomic distances (works well for organic XYZ)."""
    bonds: list[Bond] = []
    for i, first in enumerate(atoms):
        radius_i = COVALENT_RADII.get(first.element, 1.4)
        for j in range(i + 1, len(atoms)):
            second = atoms[j]
            radius_j = COVALENT_RADII.get(second.element, 1.4)
            distance = math.dist(first.position, second.position)
            lower = 0.45
            upper = 1.22 * (radius_i + radius_j)
            if lower < distance <= upper:
                bonds.append(Bond(i, j, 1.0))
    return bonds


def _parse_bonds(raw_bonds: Any, atom_count: int) -> list[Bond]:
    if raw_bonds is None:
        return []
    if not isinstance(raw_bonds, list):
        raise ValueError("bonds 必须是列表")
    if not raw_bonds:
        return []
    first = raw_bonds[0]
    is_matrix = (
        isinstance(first, list)
        and len(raw_bonds) == atom_count
        and len(first) != 3
        and (len(first) == atom_count or len(first) < atom_count)
    )
    # A three-atom matrix has rows of length 3; treat it as a matrix when every
    # top-level entry is a row rather than a 2/3-element bond record.
    if isinstance(first, list) and len(raw_bonds) == atom_count and all(isinstance(row, list) for row in raw_bonds):
        if not (len(first) in (2, 3) and all(isinstance(x, (int, float)) or x is None for x in first)):
            is_matrix = True
        elif atom_count == 3 and len(first) == 3:
            # [[null,1,null],[1,null,1],[null,1,null]] is a matrix; [[0,1,1],...]
            # with numeric diagonal is not.
            is_matrix = first[0] is None or all(row[0] is None for row in raw_bonds if isinstance(row, list))
    if is_matrix:
        bonds: list[Bond] = []
        for i, row in enumerate(raw_bonds):
            if not isinstance(row, list):
                raise ValueError("键矩阵的行必须是列表")
            for j in range(i + 1, atom_count):
                if len(row) == atom_count:
                    value = row[j]
                elif len(row) == atom_count - i - 1:
                    value = row[j - i - 1]
                elif j < len(row):
                    value = row[j]
                else:
                    continue
                if value is not None and float(value) != 0.0:
                    bonds.append(Bond(i, j, float(value)))
        return bonds
    bonds = []
    for item in raw_bonds:
        if isinstance(item, dict):
            bonds.append(Bond(int(item["a"]), int(item["b"]), float(item.get("order", 1.0))))
        elif isinstance(item, (list, tuple)) and len(item) >= 2:
            bonds.append(Bond(int(item[0]), int(item[1]), float(item[2]) if len(item) > 2 else 1.0))
        else:
            raise ValueError("无法识别的 bonds 数据")
    return bonds


def parse_lme_data(data: Any, title: str = "") -> Molecule:
    """Parse an LME JSON/YAML molecule object."""
    if not isinstance(data, dict):
        raise ValueError("LME 分子数据必须是一个映射（对象）")
    raw_atoms = data.get("atoms")
    if not isinstance(raw_atoms, list) or not raw_atoms:
        raise ValueError("LME 文件中没有原子")
    atoms = [Atom.from_dict(item) for item in raw_atoms]
    raw_bonds = data.get("bonds")
    bonds = _parse_bonds(raw_bonds, len(atoms))
    if raw_bonds is None:
        bonds = infer_bonds(atoms)
    return Molecule(atoms=atoms, bonds=bonds, title=title or str(data.get("title", "") or ""))


def parse_xyz(text: str) -> Molecule:
    lines = text.lstrip("\ufeff").splitlines()
    if len(lines) < 2:
        raise ValueError("XYZ 文件至少需要原子数行和标题行")
    try:
        count = int(lines[0].strip())
    except ValueError as exc:
        raise ValueError("XYZ 第一行必须是原子总数") from exc
    if count <= 0:
        raise ValueError("XYZ 文件不包含原子")
    atom_lines = lines[2:]
    if len(atom_lines) < count:
        raise ValueError(f"XYZ 声明了 {count} 个原子，但只找到 {len(atom_lines)} 行")
    atoms: list[Atom] = []
    for line_no, line in enumerate(atom_lines[:count], start=3):
        parts = line.split()
        if len(parts) < 4:
            raise ValueError(f"第 {line_no} 行坐标不完整")
        try:
            atom = Atom(
                element=element_symbol(parts[0]),
                x=float(parts[1]),
                y=float(parts[2]),
                z=float(parts[3]),
            )
        except ValueError as exc:
            raise ValueError(f"第 {line_no} 行：{exc}") from exc
        if not all(math.isfinite(v) for v in atom.position):
            raise ValueError(f"第 {line_no} 行包含非有限坐标")
        atoms.append(atom)
    return Molecule(atoms=atoms, bonds=infer_bonds(atoms), title=lines[1].strip())


def parse_molecule(content: str | bytes, filename: str) -> Molecule:
    """Parse a molecule from an uploaded filename and its text content."""
    if isinstance(content, bytes):
        try:
            content = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("文件必须使用 UTF-8 编码") from exc
    text = content.strip()
    if not text:
        raise ValueError("文件为空")
    suffix = Path(filename or "").suffix.lower()
    title = Path(filename or "molecule").stem
    if suffix == ".xyz" or text.upper().startswith("XYZ"):
        xyz_text = text[3:].lstrip() if text.upper().startswith("XYZ") else text
        molecule = parse_xyz(xyz_text)
        molecule.title = molecule.title or title
        return molecule
    try:
        data = json.loads(text) if suffix in {".json", ".lme"} or text[:1] in "[{" else yaml.safe_load(text)
    except (json.JSONDecodeError, yaml.YAMLError) as exc:
        raise ValueError(f"无法解析文件内容：{exc}") from exc
    molecule = parse_lme_data(data, title=title)
    molecule.title = molecule.title or title
    return molecule


def parse_substituent(content: str | bytes, filename: str) -> Substituent:
    if isinstance(content, bytes):
        try:
            content = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("文件必须使用 UTF-8 编码") from exc
    text = content.strip()
    if not text:
        raise ValueError("取代基文件为空")
    try:
        data = json.loads(text) if text[:1] in "[{" else yaml.safe_load(text)
    except (json.JSONDecodeError, yaml.YAMLError) as exc:
        raise ValueError(f"无法解析取代基文件：{exc}") from exc
    stem = Path(filename or "substituent").stem
    base = parse_lme_data(data, title=stem)
    slug = slugify(stem) or "substituent"
    return Substituent(
        atoms=base.atoms,
        bonds=base.bonds,
        title=stem,
        id=slug,
        name=str(data.get("name", "") or stem) if isinstance(data, dict) else stem,
        formula=str(data.get("formula", "") or ""),
        category="Custom",
        description=str(data.get("description", "") or "Imported LME substituent") if isinstance(data, dict) else "Imported LME substituent",
    )


def molecule_to_xyz(molecule: Molecule, title: str = "LME Studio") -> str:
    lines = [str(len(molecule.atoms)), title.replace("\n", " ").replace("\r", " ")]
    for atom in molecule.atoms:
        lines.append(f"{atom.element:<2} {atom.x: .8f} {atom.y: .8f} {atom.z: .8f}")
    return "\n".join(lines) + "\n"


def to_lme_dict(molecule: Molecule) -> dict[str, Any]:
    """Serialize a molecule in the native .lme / LME YAML object format."""
    count = len(molecule.atoms)
    matrix: list[list[float | None]] = [[None] * count for _ in range(count)]
    for bond in molecule.bonds:
        matrix[bond.a][bond.b] = float(bond.order)
        matrix[bond.b][bond.a] = float(bond.order)
    return {
        "atoms": [
            {
                "element": atomic_number(atom.element),
                "position": [round(atom.x, 5), round(atom.y, 5), round(atom.z, 5)],
                "formal_charge": float(atom.formal_charge),
            }
            for atom in molecule.atoms
        ],
        "bonds": matrix,
        "ids": None,
        "groups": None,
    }


def substituent_to_lme_text(substituent: Substituent) -> str:
    return json.dumps(to_lme_dict(substituent), ensure_ascii=False, separators=(",", ":"))


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:40]


def unique_slug(base: str, existing: set[str]) -> str:
    slug = slugify(base) or "substituent"
    candidate = slug
    counter = 2
    while candidate in existing:
        candidate = f"{slug}-{counter}"
        counter += 1
    existing.add(candidate)
    return candidate
