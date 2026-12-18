import json

import pytest

from lme_studio.models import (
    Atom,
    Bond,
    Molecule,
    Substituent,
    element_symbol,
    parse_lme_data,
    parse_molecule,
    parse_substituent,
    parse_xyz,
    substituent_to_lme_text,
)


def test_example_molecule_has_expected_shape(molecule):
    assert len(molecule.atoms) == 20
    assert len(molecule.bonds) == 20
    assert molecule.formula == "C8H9NO2"
    assert molecule.title == "Paracetamol (acetaminophen)"
    assert molecule.bonded(6, 16)


def test_parse_xyz_infers_connectivity_from_distances():
    text = "3\nwater\nO 0 0 0\nH 0 0 0.96\nH 0.9 0 0.1\n"
    mol = parse_xyz(text)
    assert mol.formula == "H2O"
    assert len(mol.bonds) == 2
    assert mol.bonded(0, 1)
    assert not mol.bonded(1, 2)


def test_parse_molecule_accepts_xyz_prefixed_text():
    text = "XYZ\n2\nhydrogen\nH 0 0 0\nH 0 0 0.74\n"
    mol = parse_molecule(text, "hydrogen.xyz")
    assert len(mol.atoms) == 2
    assert len(mol.bonds) == 1
    assert mol.formula == "H2"


def test_lme_bond_matrix_is_parsed():
    data = {
        "atoms": [
            {"element": 1, "position": [0.6, 0.0, 0.0]},
            {"element": 9, "position": [1.35, 0.0, 0.0]},
        ],
        "bonds": [[None, 1.0], [1.0, None]],
    }
    mol = parse_lme_data(data, title="fluoro")
    assert mol.atoms[1].element == "F"
    assert len(mol.bonds) == 1
    assert mol.bonds[0].order == 1.0


def test_lme_without_bonds_infers_them():
    data = {
        "atoms": [
            {"element": "O", "position": [0, 0, 0]},
            {"element": "H", "position": [0, 0, 0.96]},
        ]
    }
    assert len(parse_lme_data(data).bonds) == 1


def test_substituent_roundtrip_and_dummy_atom_requirement(library):
    fluoro = library["fluoro"]
    assert fluoro.atoms[0].element == "H"
    assert fluoro.atoms[1].element == "F"
    assert fluoro.formula == "F"
    text = substituent_to_lme_text(fluoro)
    parsed = parse_substituent(text, "fluoro.lme")
    assert parsed.atoms[1].element == "F"
    assert len(parsed.bonds) == 1
    assert parsed.id == "fluoro"

    with pytest.raises(ValueError, match="第 0 与第 1"):
        Substituent(
            atoms=[Atom("H", 0, 0, 0), Atom("F", 1.3, 0, 0), Atom("H", 2.0, 0, 0)],
            bonds=[Bond(0, 2)],
        )


def test_parse_substituent_from_json_text():
    text = json.dumps(
        {
            "name": "Test group",
            "atoms": [
                {"element": "Cl", "position": [0.0, 0.0, 0.0]},
                {"element": "Cl", "position": [1.2, 0.0, 0.0]},
            ],
            "bonds": [[None, 1], [1, None]],
        }
    )
    sub = parse_substituent(text, "my-group.lme")
    assert sub.id == "my-group"
    assert sub.name == "Test group"
    assert sub.category == "Custom"


def test_invalid_xyz_and_elements_are_rejected():
    with pytest.raises(ValueError, match="原子总数"):
        parse_xyz("x\nbad title\n")
    with pytest.raises(ValueError):
        element_symbol("not-an-element")
    with pytest.raises(ValueError, match="只找到"):
        parse_xyz("2\ntoo short\nH 0 0 0\n")
    with pytest.raises(ValueError, match="重复的键"):
        Molecule(atoms=[Atom("H", 0, 0, 0), Atom("H", 1, 0, 0)], bonds=[Bond(0, 1), Bond(0, 1)])
