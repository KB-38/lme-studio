"""Regenerate the bundled substituent library and sample molecule.

Requires RDKit (``pip install rdkit``).  The generated files are committed so
the application itself runs with only Python and PyYAML.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

from rdkit import Chem
from rdkit.Chem import AllChem

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from lme_studio.chemistry import _rotate, _rotation_to_x  # noqa: E402
from lme_studio.models import (  # noqa: E402
    Atom,
    Molecule,
    Substituent,
    formula_for_atoms,
    molecule_to_xyz,
    substituent_to_lme_text,
)


GROUPS = [
    ("methyl", "甲基", "Methyl", "alkyl", "*C", "最简单的烷基取代基"),
    ("ethyl", "乙基", "Ethyl", "alkyl", "*CC", "构象灵活的碳链"),
    ("isopropyl", "异丙基", "Isopropyl", "alkyl", "*C(C)C", "支链烷基"),
    ("tert-butyl", "叔丁基", "tert-Butyl", "alkyl", "*C(C)(C)C", "大位阻烷基"),
    ("cyclopropyl", "环丙基", "Cyclopropyl", "alkyl", "*C1CC1", "三元脂环"),
    ("phenyl", "苯基", "Phenyl", "aryl", "*c1ccccc1", "最常用的芳基"),
    ("benzyl", "苄基", "Benzyl", "aryl", "*Cc1ccccc1", "亚甲基连接的苯基"),
    ("naphthalen-1-yl", "1-萘基", "1-Naphthyl", "aryl", "*c1ccc2ccccc2c1", "稠合双环芳基"),
    ("fluoro", "氟基", "Fluoro", "halogen", "*F", "最小、电负性最高的卤素"),
    ("chloro", "氯基", "Chloro", "halogen", "*Cl", "常见的卤素取代基"),
    ("bromo", "溴基", "Bromo", "halogen", "*Br", "常用于偶联反应"),
    ("iodo", "碘基", "Iodo", "halogen", "*I", "高极化率卤素"),
    ("hydroxyl", "羟基", "Hydroxyl", "oxygen", "*O", "经典氢键供体/受体"),
    ("methoxy", "甲氧基", "Methoxy", "oxygen", "*OC", "给电子含氧取代基"),
    ("ethoxy", "乙氧基", "Ethoxy", "oxygen", "*OCC", "较柔性的烷氧基"),
    ("carboxyl", "羧基", "Carboxyl", "oxygen", "*C(=O)O", "酸性官能团"),
    ("acetyl", "乙酰基", "Acetyl", "oxygen", "*C(=O)C", "羰基甲基"),
    ("formyl", "甲酰基", "Formyl", "oxygen", "*C=O", "醛基"),
    ("hydroxymethyl", "羟甲基", "Hydroxymethyl", "oxygen", "*CO", "带羟基的苄位碳"),
    ("trifluoromethoxy", "三氟甲氧基", "Trifluoromethoxy", "fluoro", "*OC(F)(F)F", "强吸电子含氟烷氧基"),
    ("trifluoromethyl", "三氟甲基", "Trifluoromethyl", "fluoro", "*C(F)(F)F", "代谢稳定性常用的含氟基团"),
    ("difluoromethyl", "二氟甲基", "Difluoromethyl", "fluoro", "*C(F)F", "弱氢键供体含氟基团"),
    ("fluoromethyl", "氟甲基", "Fluoromethyl", "fluoro", "*CF", "单氟代甲基"),
    ("amino", "氨基", "Amino", "nitrogen", "*N", "基础含氮官能团"),
    ("dimethylamino", "二甲氨基", "Dimethylamino", "nitrogen", "*N(C)C", "给电子叔胺基"),
    ("cyano", "氰基", "Cyano", "nitrogen", "*C#N", "线性强吸电子基"),
    ("nitro", "硝基", "Nitro", "nitrogen", "*[N+](=O)[O-]", "强吸电子硝基"),
    ("vinyl", "乙烯基", "Vinyl", "other", "*C=C", "可聚合碳碳双键"),
    ("ethynyl", "乙炔基", "Ethynyl", "other", "*C#C", "可点击化学的端炔"),
]

ATTACHMENT_DISTANCE = {
    "H": 1.093, "B": 1.20, "C": 1.093, "N": 1.012, "O": 0.969, "F": 1.35,
    "Si": 1.48, "P": 1.42, "S": 1.34, "Cl": 1.75, "Br": 1.94, "I": 2.14,
}
FORMULA_OVERRIDES = {"hydroxyl": "OH", "amino": "NH2", "carboxyl": "COOH"}


def _embed(smiles: str, seed: int) -> Chem.Mol:
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        raise ValueError(f"Invalid SMILES: {smiles}")
    mol = Chem.AddHs(mol)
    for attempt in range(8):
        status = AllChem.EmbedMolecule(
            mol,
            randomSeed=seed + attempt * 97,
            useRandomCoords=attempt > 0,
            forceTol=0.0005,
            ignoreSmoothingFailures=True,
        )
        if status == 0:
            break
    else:
        raise RuntimeError(f"Could not embed {smiles}")
    return mol


def _build_atoms(mol: Chem.Mol, target_distance: float) -> list[Atom]:
    conf = mol.GetConformer()
    positions = [conf.GetAtomPosition(i) for i in range(mol.GetNumAtoms())]
    dummy = (positions[0].x, positions[0].y, positions[0].z)
    attachment = (positions[1].x, positions[1].y, positions[1].z)
    vector = tuple(attachment[i] - dummy[i] for i in range(3))
    axis, sin_angle, cos_angle = _rotation_to_x(vector)
    distance = math.sqrt(sum(component * component for component in vector))
    shift = target_distance - distance
    rotated = []
    for point in positions:
        relative = tuple(point[i] - dummy[i] for i in range(3))
        rotated.append(list(_rotate(relative, axis, sin_angle, cos_angle)))

    # Put the first non-dummy neighbour in the XY plane, on +Y.
    neighbours = [n.GetIdx() for n in mol.GetAtomWithIdx(1).GetNeighbors() if n.GetIdx() != 0]
    if neighbours:
        neighbour = rotated[neighbours[0]]
        x = neighbour[0] - rotated[1][0]
        y = neighbour[1] - rotated[1][1]
        z = neighbour[2] - rotated[1][2]
        azimuth = math.atan2(z, y)
        cos_a, sin_a = math.cos(-azimuth), math.sin(-azimuth)
        for point in rotated:
            yy, zz = point[1] - rotated[1][1], point[2] - rotated[1][2]
            point[1] = rotated[1][1] + yy * cos_a - zz * sin_a
            point[2] = rotated[1][2] + yy * sin_a + zz * cos_a
    for point in rotated:
        point[0] += shift
    atoms = []
    for idx, atom in enumerate(mol.GetAtoms()):
        atoms.append(
            Atom(
                element=atom.GetSymbol(),
                x=round(rotated[idx][0], 4),
                y=round(rotated[idx][1], 4),
                z=round(rotated[idx][2], 4),
                formal_charge=float(atom.GetFormalCharge()),
            )
        )
    return atoms


def _build_bonds(mol: Chem.Mol) -> list[tuple[int, int, float]]:
    bonds = []
    for bond in mol.GetBonds():
        order = bond.GetBondTypeAsDouble()
        bonds.append((min(bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()), max(bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()), float(order)))
    return bonds


def main() -> None:
    out_dir = ROOT / "lme_studio" / "data" / "substituents"
    out_dir.mkdir(parents=True, exist_ok=True)
    metadata = []
    for index, (slug, name, name_en, category, smiles, description) in enumerate(GROUPS):
        mol = _embed(smiles, 0x51A7 + index * 131)
        dummy_element = mol.GetAtomWithIdx(0).GetSymbol()
        if dummy_element != "*":
            raise ValueError(f"{smiles}: first atom is not the dummy")
        attachment_symbol = mol.GetAtomWithIdx(1).GetSymbol()
        target = ATTACHMENT_DISTANCE.get(attachment_symbol, 1.4)
        atoms = _build_atoms(mol, target)
        # The dummy atom's element is irrelevant to LME, but valid element 1
        # keeps the file readable by any XYZ/LME-aware viewer.
        atoms[0].element = "H"
        from lme_studio.models import Bond

        bonds = [Bond(a, b, order) for a, b, order in _build_bonds(mol)]
        sub = Substituent(
            atoms=atoms,
            bonds=bonds,
            title=name,
            id=slug,
            name=name,
            formula=FORMULA_OVERRIDES.get(slug, formula_for_atoms(atoms[1:])),
            category=category,
            description=description,
        )
        path = out_dir / f"{slug}.lme"
        path.write_text(substituent_to_lme_text(sub), encoding="utf-8")
        metadata.append(
            {
                "id": slug,
                "name": name,
                "nameEn": name_en,
                "formula": sub.formula,
                "category": category,
                "description": description,
                "atoms": len(atoms) - 1,
                "smiles": smiles,
            }
        )
        print(f"built {slug:20s} {sub.formula}")
    (ROOT / "lme_studio" / "data" / "library.json").write_text(
        json.dumps({"version": 1, "substituents": metadata}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    # A small, real 3D drug-like molecule: paracetamol (acetaminophen).
    demo = _embed("CC(=O)Nc1ccc(O)cc1", 0x51A7)
    conf = demo.GetConformer()
    demo_atoms = [
        Atom(
            demo.GetAtomWithIdx(i).GetSymbol(),
            round(conf.GetAtomPosition(i).x, 5),
            round(conf.GetAtomPosition(i).y, 5),
            round(conf.GetAtomPosition(i).z, 5),
        )
        for i in range(demo.GetNumAtoms())
    ]
    from lme_studio.models import Bond, infer_bonds

    demo_bonds = infer_bonds(demo_atoms)
    demo_mol = Molecule(atoms=demo_atoms, bonds=demo_bonds, title="paracetamol")
    (ROOT / "lme_studio" / "examples" / "paracetamol.xyz").write_text(
        molecule_to_xyz(demo_mol, "Paracetamol (acetaminophen)"),
        encoding="utf-8",
    )
    print(f"built paracetamol: {len(demo_atoms)} atoms, {len(demo_bonds)} bonds")


if __name__ == "__main__":
    main()
