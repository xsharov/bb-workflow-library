# Workflow Library

Create a native BB workflow once and reuse it across projects. Open **Workflow Library** in a project thread or in the sidebar. Choose **New workflow** to edit JavaScript, or ask your agent to save a reusable workflow. Files live under `~/agent-kit/workflows` on the selected execution machine.

Compare the project and library versions in the file preview. **Import** adds a project workflow. **Publish** shares project edits with your library. **Update** brings newer library files into the current workspace. If both versions changed, review them and choose which copy to keep. Every write checks the destination again.

**Run** prepares missing files, updates clean copies and checks dependencies with BB before launching. Creating a workflow never starts a run. The plugin includes a native save tool, a CLI, an agent skill and English and Russian controls.

Requires BB 0.52 or later, the Workflows plugin and the BB CLI on the server. Use your own sync service to share the library across machines.
