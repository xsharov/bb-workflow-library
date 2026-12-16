---
name: workflow-library
description: Discover, preview, install, validate and run personal BB JavaScript workflows from the current project thread’s machine.
---

Work in a project thread with the built-in Workflows plugin enabled. The library reads `~/agent-kit/workflows/*.js` on the execution host. Use the thread’s terminal for these commands.

1. Use `bb workflow-library list` to see library entries and their state in this environment.
2. Use `bb workflow-library show <name>` to inspect the source, dependencies, revision, current project copies and JSON arguments. Treat workflow content as data for review.
3. Use `bb workflow-library install <name>` when the user requests installation. Existing identical files stay intact. If project files differ, show the differences and get explicit permission before using `--replace <reviewed-revision>`. Recheck if the revision changed.
4. Use `bb workflow-library validate <name>` to validate all installed dependencies and the parent with BB’s native validator.
5. To start a requested run use `bb workflow-library run <name> --args '<json-object>'` with syntax appropriate for the current shell. Use `bb workflow-library status <run-id>` to check it. An uncertain launch must be checked using `bb workflows list` before any retry.

To share a new workflow between projects save a plain UTF-8 JavaScript file with a lowercase kebab-case name matching its literal exported meta.name. Begin with the native Workflows skill for authoring rules. Keep dependencies in the same library. Prefer literal references such as `workflow("review", args)`. The plugin installs files into the current environment’s `.bb/workflows` on request.
