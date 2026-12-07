# Shelly Scripts

A collection of scripts for Shelly devices. Scripts may target a specific model
or support multiple models; each script's documentation describes its device
compatibility and requirements.

## Getting started

1. Choose a script from the list below and read its README to check what it does,
   which devices and firmware it supports, and any safety considerations.
2. Follow its installation guide, including all prerequisites and configuration
   steps, before installing it on a device.
3. Use the script's README for usage, verification, and troubleshooting guidance.

Do not install a script until its documentation and tests are available and you
have checked that it is suitable for your device and connected equipment.

## Scripts

| Script | Description | Status |
| --- | --- | --- |
| [Boiler dynamic scheduler](scripts/boiler-dynamic-scheduler/README.md) | Schedules a Shelly Pro 2 boiler using Belgian day-ahead prices from the Energy-Charts API (no token needed), with fixed fallback, a button or web UI boost, an O2 fallback indicator, and a status and settings panel in the device web UI. Requires firmware 2.2.0 or newer. | Unit-tested; price fetch and planning verified on a Pro 2 with firmware 2.2.0. Operator checks pending. |

## Repository structure

```text
scripts/
  README.md
  <script-name>/
    README.md
    script.js
    docs/
      installation.md
    tests/
```

Each script lives in its own directory under `scripts/` and must include a
`README.md`, an installation guide, and a suite of unit tests. The README
describes the script and its usage and links to the installation guide, which
must clearly explain all prerequisites and setup steps. Additional guides may
be placed in `docs/`.

See [scripts/README.md](scripts/README.md) for the contribution and organization
guidelines.

## Safety

Review a script and its device requirements before installing or running it.
Scripts can affect connected equipment; test changes carefully and retain any
required device protections and interlocks.
