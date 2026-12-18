# Changelog

All notable changes to LME Studio are documented in this file.
The project follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-18

### Added

- A local browser workbench for choosing a molecule, defining one or more
  substitution sites, and assigning substituents from a bundled 29-member
  library.
- Interactive 3D molecular views, atom picking, explicit center/leaving-atom
  selectors, live substitution previews, and a Cartesian-product combination
  catalog.
- Import of XYZ molecules and LME/JSON/YAML molecules and substituents, plus
  custom substituent management in the current browser session.
- LME workflow export as a ready-to-run zip (`workflow.inp.yaml`,
  `molecule.xyz`, selected `.lme` files, `manifest.json`, and a README).
- Local `lmers` detection, manual runner path selection, isolated job
  execution, live logs, cancellation, result-structure previews, and a
  downloadable results archive.
- A dependency-light Python backend using only the standard library and
  PyYAML, with a vendored 3Dmol.js build for offline 3D rendering.
- Automated Python tests, packaging metadata, continuous integration on Linux
  and Windows, and project screenshots.
