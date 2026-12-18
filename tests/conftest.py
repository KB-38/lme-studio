from pathlib import Path

import pytest

from lme_studio.library import builtin_library
from lme_studio.models import parse_xyz


ROOT = Path(__file__).resolve().parents[1]
EXAMPLE_PATH = ROOT / "lme_studio" / "examples" / "paracetamol.xyz"


@pytest.fixture
def molecule():
    return parse_xyz(EXAMPLE_PATH.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def library():
    return builtin_library()


@pytest.fixture
def project_payload(molecule):
    """Two sites, two combinations, and one substituent only on the second site."""
    return {
        "name": "Test Molecule",
        "molecule": molecule.to_dict(),
        "customLibrary": [],
        "sites": [
            {"center": 6, "replace": 16, "substituentIds": ["fluoro", "methyl"]},
            {"center": 8, "replace": 17, "substituentIds": ["hydroxyl"]},
        ],
        "exportStructures": True,
    }
