# Scripts

Store each Shelly script in a descriptively named directory:

```text
scripts/
  <script-name>/
    README.md
    script.js
    docs/
      installation.md
    tests/
```

Each script requires a README, an installation guide, and a suite of unit tests.
The script's `README.md` should include:

- What the script does and any side effects
- Supported Shelly models, device profile, and firmware requirements
- An overview of required components, configuration, and permissions
- A link to `docs/installation.md` and instructions for usage
- How to verify behavior and recover or uninstall the script
- How to run its unit tests and any test prerequisites

The installation guide must provide the steps needed to install and configure
the script from start to finish. Clearly document every prerequisite, including
account or API token registration, permissions, and other manual setup where
applicable. Explain how to store credentials securely without publishing them.
Link any additional guides in `docs/` from the README.

Unit tests should exercise the script's behavior and relevant failure and edge
cases without needing a live device or external service. Mock device APIs and
network interactions as needed. Document the test command; unit tests reduce
but do not replace careful checks on the target device.

Do not assume compatibility across models: document and verify each supported
device explicitly.
