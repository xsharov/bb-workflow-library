import type { BbPluginApi } from "@get-bb/plugin-sdk"
import type { createService } from "./server"
import { isWorkflowName } from "./core"

const commands = [
  ["list", "", "Show the library and project workflows"],
  ["show", "<name>", "Review both versions, dependencies and the current revision"],
  ["save", "<name> (--file <relative.js> | --source <js> | --source-json <json-string>) [--prepare]", "Create a library entry. Prepare also installs and validates"],
  ["import", "<name>", "Copy project workflows to the library without replacing files"],
  ["publish", "<name> [--replace <revision>]", "Publish project edits to the personal library"],
  ["install", "<name> [--replace <revision>]", "Install the library workflow and dependencies"],
  ["update", "<name> [--replace <revision>]", "Apply library changes to a project"],
  ["validate", "<name>", "Validate synchronized files using BB"],
  ["run", "<name> [--args <json>]", "Install missing or safe updates, validate, then launch"],
  ["status", "<run-id>", "Inspect a run from this thread"],
].map(([name, argumentsText, summary]) => ({ name, summary, usage: ("bb workflow-library " + name + " " + argumentsText).trim() }))

export function registerCli(bb: BbPluginApi, service: ReturnType<typeof createService>) {
  bb.cli.register({
    name: "workflow-library",
    summary: "Manage reusable BB workflows on the execution machine",
    commands,
    rendersHelp: true,
    async run(argv, { threadId, signal }) {
      try {
        const args = argv.at(-1) === "--json" ? argv.slice(0, -1) : argv
        const [action, name, flag, value, option] = args
        if (!args.length || args.includes("--help") || args.includes("-h")) {
          const help = commands.filter(c => !action || action.startsWith("-") || c.name === action)
          return { exitCode: 0, stdout: help.map(c => c.usage + "  —  " + c.summary).join("\n") + "\n" }
        }
        if (!threadId) throw new Error("Run this command inside a BB project thread.")
        const done = (payload: unknown) => ({ exitCode: 0, stdout: JSON.stringify(payload) + "\n" })
        const usage = new Error("See bb workflow-library --help for the available commands.")
        if (action === "list" && args.length === 1) return done(await service.catalog({ threadId }))
        if (action === "status" && args.length === 2) return done(await service.status({ threadId, runId: name }))
        if (!isWorkflowName(name)) throw new Error("Specify a valid lowercase kebab-case workflow name.")
        if (action === "save") {
          if (args.length !== 4 && !(args.length === 5 && option === "--prepare")) throw usage
          const prepare = option === "--prepare"
          if (flag === "--file") return done(await service.saveDraft({ threadId, name, file: value }, prepare, signal))
          if (flag !== "--source" && flag !== "--source-json") throw usage
          const source = flag === "--source-json" ? JSON.parse(value) : value
          if (typeof source !== "string") throw new Error("Expected JavaScript source as a string.")
          return done(await service.saveDraft({ threadId, name, source }, prepare, signal))
        }
        if (![2, 4].includes(args.length)) throw usage
        const detail = await service.detail({ threadId, name })
        const target = { threadId, name, revision: detail.revision }
        if (action === "show" && args.length === 2) return done(detail)
        if (action === "import" && args.length === 2) return done(await service.import(target))
        if (action === "install" || action === "publish" || action === "update") {
          if (args.length === 4 && flag !== "--replace") throw usage
          if (flag && value !== target.revision) throw new Error("Run show again and review the current revision.")
          return done(await service[action]({ ...target, overwrite: flag === "--replace" }))
        }
        if (action === "validate" && args.length === 2) return done(await service.validate(target))
        if (action === "run" && (args.length === 2 || flag === "--args")) {
          return done(await service.run({ ...target, args: JSON.parse(value ?? "{}") }))
        }
        throw usage
      } catch (error) {
        return { exitCode: 1, stderr: (error instanceof Error ? error.message : "Workflow Library failed.") + "\n" }
      }
    },
  })
}
