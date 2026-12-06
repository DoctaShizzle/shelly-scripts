# Shelly Scripts

A collection of scripts for Shelly devices. Scripts may target a specific model
or support multiple models; each script's documentation describes its device
compatibility and requirements.

## Repository structure

```text
scripts/
  README.md
  <script-name>/
    README.md
    script.js
    docs/                  # Optional: detailed usage, installation, or other guides
```

Each script lives in its own directory under `scripts/` and must include a
`README.md` with its purpose, supported devices and firmware, configuration,
usage, and installation instructions. Add separate documents in a `docs/`
subdirectory when the instructions need more detail, and link to them from the
script's README.

See [scripts/README.md](scripts/README.md) for the contribution and organization
guidelines.

## Safety

Review a script and its device requirements before installing or running it.
Scripts can affect connected equipment; test changes carefully and retain any
required device protections and interlocks.
