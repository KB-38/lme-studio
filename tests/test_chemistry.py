import pytest

from lme_studio.chemistry import (
    Site,
    SubstitutionError,
    preview_substitutions,
    substitute,
    validate_site,
    validate_sites,
)


def test_fluoro_substitution_replaces_leaving_atom(molecule, library):
    result = substitute(molecule, 6, 16, library["fluoro"])
    assert len(result.atoms) == len(molecule.atoms)
    assert result.atoms[16].element == "F"
    assert result.atoms[6].element == "C"
    assert result.formula == "C8H8FNO2"
    assert result.title.endswith("_fluoro")
    assert molecule.atoms[16].element == "H"


def test_methyl_substitution_appends_atoms_and_bonds(molecule, library):
    result = substitute(molecule, 6, 16, library["methyl"])
    assert len(result.atoms) == 23
    assert len(result.bonds) == 23
    assert result.formula == "C9H11NO2"
    assert result.atoms[16].element == "C"
    assert result.bonded(6, 16)


def test_preview_applies_steps_in_order(molecule, library):
    steps = [
        {"center": 6, "replace": 16, "substituentId": "fluoro"},
        {"center": 8, "replace": 17, "substituentId": "methyl"},
    ]
    result = preview_substitutions(molecule, steps, library)
    assert result.formula == "C9H10FNO2"
    assert result.atoms[16].element == "F"
    assert result.atoms[17].element == "C"
    assert result.title == "Paracetamol (acetaminophen)_fluoro_methyl"
    # The input molecule must stay untouched for the preview cancellation path.
    assert molecule.atoms[16].element == "H"


@pytest.mark.parametrize(
    ("center", "replace"),
    [(6, 6), (0, 19), ("6", 16), (6, True), (6, 999)],
)
def test_validate_site_rejects_invalid_pairs(molecule, center, replace):
    with pytest.raises(SubstitutionError):
        validate_site(molecule, center, replace)


def test_validate_sites_rejects_reused_and_overlapping_atoms(molecule):
    with pytest.raises(SubstitutionError, match="中心原子 6"):
        validate_sites(molecule, [Site(6, 16), Site(6, 5)])
    with pytest.raises(SubstitutionError, match="离去原子 6"):
        validate_sites(molecule, [Site(5, 6), Site(7, 6)])
    with pytest.raises(SubstitutionError, match="同时被用作"):
        validate_sites(molecule, [Site(6, 7), Site(7, 8)])
    # A valid chain: two different, non-overlapping bonded pairs.
    validate_sites(molecule, [Site(6, 16), Site(8, 17)])


def test_preview_rejects_unknown_substituent_and_appended_indices(molecule, library):
    with pytest.raises(SubstitutionError, match="找不到取代基"):
        preview_substitutions(
            molecule,
            [{"center": 6, "replace": 16, "substituentId": "does-not-exist"}],
            library,
        )
    steps = [
        {"center": 6, "replace": 16, "substituentId": "methyl"},
        {"center": 20, "replace": 21, "substituentId": "fluoro"},
    ]
    with pytest.raises(SubstitutionError, match="只能使用原始分子"):
        preview_substitutions(molecule, steps, library)
