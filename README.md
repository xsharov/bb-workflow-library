# Workflow Library for BB

Keep a personal collection of native JavaScript workflows and use them from any BB project. The sidebar lets you choose a thread. The thread tab uses the current project environment directly. Both views show the execution machine’s library and the files already installed in that workspace.

## Install

Use BB 0.52 or newer. Install the BB CLI in **Settings → General → Command line** on the BB server. In a terminal on that machine, run the following commands.

```sh
bb plugin enable workflows
bb plugin install https://github.com/xsharov/bb-workflow-library --yes
```

The plugin uses the server CLI to call BB's built-in [Workflows](https://github.com/get-bb/bb/tree/main/plugins/workflows). Install it on each independent BB server. For a remote execution machine, put the library files on that machine. Any file sync service can keep the library current.

## Try it

Create `~/agent-kit/workflows/word-count.js` in your home directory. On Windows the root is `%USERPROFILE%\agent-kit\workflows`.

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

1. Open a project thread and select **Workflow Library**. Use **Refresh** after editing library files.
2. Select **word-count**. Inspect the file preview and choose **Install in project**. BB creates `.bb/workflows/word-count.js` in that environment.
3. Choose **Validate**, edit the JSON arguments, and press **Run**. This example returns a word count without starting a worker. For a workflow that calls an agent, the normal provider usage and permissions apply.
4. Choose **Check status** for a run summary. The native Workflows panel retains the full run history.

## Updates and dependencies

Keep UTF-8 files directly in the library. Names must match `meta.name` and use lowercase kebab case. Open the source and project previews when the versions differ. The library checks both versions again before writing and asks for confirmation before replacing different content. It installs dependencies first. Each file uses a conditional write. If a later write fails, the error lists the earlier writes so you can inspect them and retry.

Use literal children such as `workflow("review", args)` or `workflow({name: "review"}, args)`. The inspector parses the source without executing it. It rejects dynamic child names, aliases, cycles, nested grandchildren, paths outside the native workflow folder, files over 512 KiB and libraries over 256 files. Input templates are suggestions. BB performs final validation on the execution host. Running revalidates the installed dependencies and the parent.

## CLI

From a project thread terminal, the following commands operate on the same files as the UI.

```sh
bb workflow-library list
bb workflow-library show word-count
bb workflow-library install word-count
bb workflow-library validate word-count
bb workflow-library run word-count --args '{"text":"A short example"}'
bb workflow-library status <run-id>
```

For a changed copy, review `show` and use `install <name> --replace <reviewed-revision>` only if you intend to replace those exact files. The example uses POSIX shell quoting. The UI accepts raw JSON on all platforms. Run arguments are limited to 16 KiB. If a launch times out, check `bb workflows list` before retrying.

## Development

Run `npm ci`, `npm run typecheck`, `npm test` and `bb plugin build .` with Node.js 24 and BB installed. Git installations build from source. The plugin needs no cloud account or separate backend. Like other BB plugins it runs with the server’s permissions, so review the code and workflow sources before use.
