# Scripts

Store each Shelly script in a descriptively named directory:

```text
scripts/
  <script-name>/
    README.md
    script.js
    docs/                  # Optional supporting documentation
```

The script's `README.md` is required. Include:

- What the script does and any side effects
- Supported Shelly models, device profile, and firmware requirements
- Required components, configuration, and permissions
- Installation, configuration, and usage steps
- How to verify behavior and recover or uninstall the script

Keep detailed guides in `docs/` when useful, and link to them from the README.
Do not assume compatibility across models: document and verify each supported
device explicitly.
