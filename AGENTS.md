# Agent instructions

## Repository layout

- Place each script in a descriptive directory under `scripts/`.
- Each script requires `script.js`, a `README.md`, `docs/installation.md`, and
  a suite of unit tests in `tests/`. See [scripts/README.md](scripts/README.md).
- Keep the script list in [README.md](README.md) current, including the status
  of unfinished scripts. Link to each script's README when it is available.

## Documentation

- Document purpose, side effects, supported devices and firmware, configuration,
  usage, verification, recovery, and the unit test command in each script's
  README. Link to the installation guide and any other supporting documents.
- Write the installation guide as a complete procedure. Clearly explain all
  prerequisites, including account or API token registration, permissions,
  manual setup, and secure credential storage when applicable.
- Update documentation when changing behavior, requirements, or setup.

## Implementation and verification

- Write for the target Shelly scripting runtime and documented device APIs;
  do not assume Node.js or browser APIs are available on the device.
- Identify device, firmware, component IDs, and intended effects before
  implementing device control. Do not assume compatibility across models.
- Cover behavior, edge cases, and failure paths with unit tests that mock Shelly
  APIs and external services. Run the relevant tests and report the results.
  Unit tests do not establish compatibility with actual device firmware.
- Preserve device protections and interlocks. Do not deploy, start, or operate
  scripts on a live device without explicit authorization.
- Never commit credentials or log secrets.
