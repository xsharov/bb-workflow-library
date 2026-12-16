# Workflow Library

Reuse native BB workflows across projects. Keep JavaScript files under `~/agent-kit/workflows` on each execution machine. Open **Workflow Library** in a project thread or in the sidebar, then pick the target thread.

The library lists each workflow’s dependencies and shows the files that would change in the project. Compare the library source with an existing project copy before replacing it. Files that change during review require a fresh preview.

Use **Install in project**, check the generated JSON arguments, and choose **Validate** or **Run**. Native BB Workflows handles orchestration and run history. The library includes a CLI, an agent skill, and English and Russian controls.

Requires BB 0.52 or later, the Workflows plugin and the BB CLI on the server. Bring your own file sync if you use several machines.
