# Contributing to LME Studio

Thanks for helping make substituent planning easier to inspect and reproduce.

## Development setup

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
```

Run the checks before opening a pull request:

```bash
python -m pytest -q
node --check lme_studio/static/app.js
python -m compileall -q lme_studio
```

No Node.js dependency is needed to run the app; Node is used only for the
JavaScript syntax check. Live LME runs require the upstream `lmers` executable
from <https://github.com/Minglab-BUCT/LME>.

## Reporting issues

Please include:

- operating system and Python version;
- what you expected and what happened;
- the input format (never attach unpublished or sensitive structures);
- relevant terminal output or browser console errors.

For a suspected LME-specific chemistry issue, compare against a direct
`lmers -i workflow.inp.yaml` run and include a minimal workflow when possible.

## Pull requests

Keep changes focused, add tests for new backend behavior, and update the
README or CHANGELOG when user-facing behavior changes. Do not commit temporary
test profiles, virtual environments, or generated archives.
