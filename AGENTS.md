# Mental Math // repository instructions

Read [README.md](README.md), [VENDOR.md](VENDOR.md) and the relevant code and tests before editing. This standalone app uses a project-local operating guide. For ecology-operated changes follow the [shared execution protocol](https://github.com/apexSolarKiss/control-surface/blob/2501c1873294a364f3eeaaa0f079579e44f95498/protocol/AGENTS.shared.md) from the governing checkout. Use the reviewed source at Stage 1 and the exact pushed PR at Stage 2. An ASK relay carries the decision for that stage.

## Application boundaries

- The app owns question generation, numeric grading, clocks, scores and browser history. Keep the answer contract and its focused tests together.
- Review independent changes to DS files at their upstream owner. To update a vendored module, select the DS revision, copy its bytes and dependencies, update VENDOR.md and verify the browser paths.
- Serve only public/ as the application. Run the documented Node tests and exercise the changed user path on desktop and phone.
