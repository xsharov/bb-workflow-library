import type { BbPluginApi } from "@get-bb/plugin-sdk"
import { rpcContract, type ActionResult } from "./contract"
import { Library, locate } from "./library"
import { invokeWorkflow } from "./runner"

type Selection = { threadId: string; name: string }
type Checked = Selection & { revision: string }
type Input = Record<string, unknown>

export function createService(bb: BbPluginApi) {
  const active = new Set<string>()
  async function exclusive<T>(threadId: string, operation: () => Promise<T>) {
    if (active.has(threadId)) throw new Error("Wait for the current operation to finish.")
    active.add(threadId)
    try { return await operation() } finally { active.delete(threadId) }
  }

  async function load(threadId: string) {
    const library = new Library(bb, await locate(bb, threadId))
    const catalog = await library.catalog()
    return { library, catalog }
  }

  async function installed(input: Checked) {
    const { library } = await load(input.threadId)
    const item = library.detail(input.name)
    if (item.state !== "ready" || item.revision !== input.revision) {
      throw new Error("Refresh the library and install the reviewed version in the project first.")
    }
    return { location: library.location, item }
  }

  async function validate(input: Checked) {
    const { location, item } = await installed(input)
    const results: Input[] = []
    for (const file of item.files) {
      const result = await invokeWorkflow(location, "validate", file.name)
      if (result.valid === false) throw new Error("Validation failed for " + file.name)
      results.push(result)
    }
    return { message: "Validated " + item.files.map(f => f.name).join(", "), data: { results } }
  }

  return {
    catalog: async ({ threadId }: { threadId: string }) => (await load(threadId)).catalog,
    detail: async ({ threadId, name }: Selection) => (await load(threadId)).library.detail(name),
    install: (input: Checked & { overwrite: boolean }) => exclusive(input.threadId, async () => {
      const { library } = await load(input.threadId)
      return library.install(input.name, input.revision, input.overwrite)
    }),
    validate: (input: Checked) => exclusive(input.threadId, () => validate(input)),
    run: (input: Checked & { args: unknown }): Promise<ActionResult> => exclusive(input.threadId, async () => {
      await validate(input)
      const { location } = await installed(input)
      const data = await invokeWorkflow(location, "run", input.name, input.args)
      return { message: "Started " + input.name, runId: String(data.runId), data }
    }),
    status: async ({ threadId, runId }: { threadId: string; runId: string }) => {
      const data = await invokeWorkflow(await locate(bb, threadId), "status", runId)
      return { message: String(data.status ?? "Status received"), data, runId }
    },
  }
}

export default function plugin(bb: BbPluginApi) {
  const service = createService(bb)
  bb.rpc.register(rpcContract, service)
  const commands = [
      { name: "list", summary: "Show workflows and project state", usage: "bb workflow-library list" },
      { name: "show", summary: "Preview files, dependencies and arguments", usage: "bb workflow-library show <name>" },
      { name: "install", summary: "Copy a workflow and its dependencies", usage: "bb workflow-library install <name> [--replace <reviewed-revision>]" },
      { name: "validate", summary: "Validate installed files using BB", usage: "bb workflow-library validate <name>" },
      { name: "run", summary: "Validate and start an installed workflow", usage: "bb workflow-library run <name> [--args <json>]" },
      { name: "status", summary: "Inspect this thread’s run", usage: "bb workflow-library status <run-id>" },
  ]
  bb.cli.register({
    name: "workflow-library",
    summary: "Use the personal workflow library on this thread’s machine",
    commands,
    rendersHelp: true,
    async run(argv, { threadId }) {
      try {
        if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
          const help = commands.filter(c => !argv[0] || argv[0].startsWith("-") || c.name === argv[0])
          return { exitCode: 0, stdout: help.map(c => c.usage + "  —  " + c.summary).join("\n") + "\n" }
        }
        if (!threadId) throw new Error("Run this command inside a BB project thread.")
        const args = argv.filter(t => t !== "--json")
        const [action, name, flag, value] = args
        const done = (payload: unknown) => ({ exitCode: 0, stdout: JSON.stringify(payload) + "\n" })
        if (action === "list" && args.length === 1) return done(await service.catalog({ threadId }))
        if (action === "status" && args.length === 2) return done(await service.status({ threadId, runId: name }))
        if (!name || ![2, 4].includes(args.length)) throw new Error("See bb workflow-library --help for the available commands.")
        const detail = await service.detail({ threadId, name })
        const target = { threadId, name, revision: detail.revision }
        if (action === "show" && !flag) return done(detail)
        if (action === "install" && (!flag || flag === "--replace")) {
          if (flag && value !== target.revision) throw new Error("Run show again and review the current revision.")
          return done(await service.install({ ...target, overwrite: !!flag }))
        }
        if (action === "validate" && !flag) return done(await service.validate(target))
        if (action === "run" && (!flag || flag === "--args")) {
          const parsed = JSON.parse(value ?? "{}")
          return done(await service.run({ ...target, args: parsed }))
        }
        throw new Error("See bb workflow-library --help for the available commands.")
      } catch (error) {
        return { exitCode: 1, stderr: (error instanceof Error ? error.message : "Workflow Library failed.") + "\n" }
      }
    },
  })
}
