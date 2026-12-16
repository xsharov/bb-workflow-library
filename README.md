# Workflow Library for BB

Keep a personal collection of native JavaScript workflows and use them from any BB project. The sidebar lets you choose a thread. The thread tab uses the current project environment directly. Both views scan the execution machine’s library and the active workspace, including workflows that exist only in the project.

## Install

Use BB 0.52 or newer. Install the BB CLI in **Settings → General → Command line** on the BB server. In a terminal on that machine, run the following commands.

```sh
bb plugin enable workflows
bb plugin install https://github.com/xsharov/bb-workflow-library --yes
```

The plugin uses the server CLI to call BB's built-in [Workflows](https://github.com/get-bb/bb/tree/main/plugins/workflows). Install it on each independent BB server. For a remote execution machine, put the library files on that machine. Any file sync service can keep the library current.

## Create from a conversation

Start a new project thread after installing or upgrading. Ask the agent to “Create a reusable workflow named word-count that counts words in a message. Save and validate it without running it.” The plugin provides the `workflow_library_save` tool. The agent supplies the name and JavaScript. The tool creates a library file, installs the workflow and its dependencies in the active workspace and validates them with BB. It never runs the workflow. Project-only scripts and one-off executions can stay outside the library.

The default location is `~/agent-kit/workflows/<name>.js` on the execution host. A workspace copy is `.bb/workflows/<name>.js`. Library changes become available on another computer when your file sync completes. Keep secrets and computer-specific configuration out of the sources. The plugin does not upload files to a public marketplace.

## Try it in the UI

Open **Workflow Library → New workflow**, enter `word-count`, and save the starter or paste this example.

```js
export const meta = {
  name: "word-count",
  description: "Count words in the supplied text",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string", default: "A short example" } },
    required: ["text"]
  }
}
return { words: args.text.split(/\s+/).filter(Boolean).length }
```

The form saves to the library. **Install in project** copies the files without running them. **Validate** checks synchronized files. **Run** can also install missing files and update clean project copies before it validates and launches. This example starts no worker. Workflows using agents consume normal provider resources. Check status and history in the native Workflows panel.

## Review and sync

The open panel checks for changes every 15 seconds and when it gains focus. Background checks never copy files. They record only a hash for each matching pair in the plugin’s local storage, scoped to the host and workspace. No tracking files are added to the project.

| State | Action |
| --- | --- |
| Library only | Install the workflow, or run it to prepare the workspace automatically. |
| Project only | Import reusable code into the library. |
| In sync | Validate or run it. |
| Project edits | Publish your changes to the library when you want to share them. |
| Update available | Update the project, or let Run update the unmodified copy. |
| Conflict | Compare both previews and confirm which files may be replaced. |
| Invalid | Fix the indicated source or dependency and refresh. |

A conflict means both sides changed, the dependency tree has changes in opposite directions, or no common version is known. After upgrading, differing pre-existing files require review. Deleting a file never removes the copy on the other side. When you need a per-project exception, keep it local and use native Workflows directly.

Each file uses a conditional write. The plugin rechecks the reviewed revision, installs dependencies first and reports earlier writes if a later one fails. Recheck a partial installation before retrying. **Publish** writes only to the personal library. **Import** never replaces a different library file.

## CLI

Use the terminal of the intended BB project thread. The following examples show separate operations. Choose the appropriate direction after reviewing changes.

```sh
bb workflow-library list
bb workflow-library save word-count --file drafts/word-count.js --prepare
bb workflow-library show word-count
bb workflow-library install word-count
bb workflow-library validate word-count
bb workflow-library run word-count --args '{"text":"A short example"}'
bb workflow-library status <run-id>
bb workflow-library import project-only-name
bb workflow-library publish word-count
bb workflow-library update word-count
```

Draft paths are relative to the workspace root. `save` creates a new library entry. Add `--prepare` to install and validate as well. If the file already exists under `.bb/workflows/`, use `import`. A draft may also be passed as a literal `--source` argument or as a JSON-encoded string via `--source-json`. Check the local files first if validation fails after saving. For a blocked replacement, inspect `show`, then pass `--replace <reviewed-revision>` to `update` or `publish` only if you intend to replace those exact files.

## Limits

Keep up to 256 plain UTF-8 JavaScript files per folder. Use lowercase kebab-case filenames matching literal `meta.name`. Each source may be up to 512 KiB. Use literal children such as `workflow("review", args)` or `workflow({name: "review"}, args)` with one level of nesting. Dynamic names, aliases and cycles are unsupported. The inspector parses the source without executing it. Input templates are suggestions. BB performs final validation on the execution host. The UI accepts raw JSON, and run arguments are limited to 16 KiB. Check `bb workflows list` before retrying an uncertain launch.

## Development

Run `npm ci`, `npm run typecheck`, `npm test` and `bb plugin build .` with Node.js 24 and BB installed. Git installations build from source. The plugin needs no cloud account or separate backend. Like other BB plugins it runs with the server’s permissions, so review the code and workflow sources before use.
