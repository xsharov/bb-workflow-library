import type { BbPluginApi } from "@get-bb/plugin-sdk"
import { z } from "zod"
import { rpcContract, type ActionResult, type Detail } from "./contract"
import { Library, locate } from "./library"
import { invokeWorkflow } from "./runner"
import { registerCli } from "./cli"

type Selection = { threadId: string; name: string }
type Checked = Selection & { revision: string }
type Input = Record<string, unknown>
type Draft = Selection & ({ source: string } | { file: string })

const stale = "The library or workspace changed. Refresh and review the files again."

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

  async function current(input: Checked) {
    const { library } = await load(input.threadId)
    const item = library.detail(input.name)
    if (item.revision !== input.revision) throw new Error(stale)
    return { library, item }
  }

  async function prepare(library: Library, item: Detail) {
    if (item.state === "ready") return { library, item }
    if (item.state !== "missing" && item.state !== "update") {
      throw new Error("Review local edits or missing dependencies before starting a workflow. No files were replaced.")
    }
    await library.install(item.name, item.revision, false)
    const next = (await load(library.location.threadId)).library
    const ready = next.detail(item.name)
    if (ready.state !== "ready" || next.location.environmentId !== library.location.environmentId ||
        next.location.hostId !== library.location.hostId || next.location.workspace !== library.location.workspace ||
        ready.files.length !== item.files.length || ready.files.some((file, i) =>
          file.name !== item.files[i].name || file.source !== item.files[i].source)) throw new Error(stale)
    return { library: next, item: ready }
  }

  async function verify(library: Library, item: Detail, signal?: AbortSignal) {
    if (item.state !== "ready") throw new Error("Install or synchronize the workflow before validating it.")
    const results: Input[] = []
    for (const file of item.files) {
      signal?.throwIfAborted()
      const result = await invokeWorkflow(library.location, "validate", file.name)
      if (result.valid !== true) throw new Error("Validation failed for " + file.name)
      results.push(result)
    }
    return { message: "Validated " + item.files.map(f => f.name).join(", "), data: { results } }
  }

  function saveDraft(input: Draft, install: boolean, signal?: AbortSignal): Promise<ActionResult> {
    return exclusive(input.threadId, async () => {
      const { library } = await load(input.threadId)
      const source = "source" in input ? input.source : await library.readDraft(input.file)
      signal?.throwIfAborted()
      const saved = await library.save(input.name, source)
      if (!install) return saved
      try {
        signal?.throwIfAborted()
        await library.catalog()
        const item = library.detail(input.name)
        if (item.files.at(-1)?.source !== source) throw new Error(stale)
        const ready = await prepare(library, item)
        await verify(ready.library, ready.item, signal)
        return { message: saved.message + ", installed and validated. No run started.",
          data: { ...saved.data, projectFiles: ready.item.pull, validated: true } }
      } catch (error) {
        throw new Error(saved.message + ". Setup incomplete. Check project state before retrying. " +
          (error instanceof Error ? error.message : "Validation failed."))
      }
    })
  }

  function transfer(mode: "install" | "update" | "publish" | "import") {
    return (input: Checked & { overwrite?: boolean }) => exclusive(input.threadId, async () => {
      const { library } = await current(input)
      return library.transfer(mode, input.name, input.revision, input.overwrite === true)
    })
  }

  return {
    catalog: async ({ threadId }: { threadId: string }) => (await load(threadId)).catalog,
    detail: async ({ threadId, name }: Selection) => (await load(threadId)).library.detail(name),
    save: (input: Selection & { source: string }) => saveDraft(input, false),
    saveDraft,
    install: transfer("install"),
    update: transfer("update"),
    import: transfer("import"),
    publish: transfer("publish"),
    validate: (input: Checked) => exclusive(input.threadId, async () => {
      const { library, item } = await current(input)
      return verify(library, item)
    }),
    run: (input: Checked & { args: unknown }): Promise<ActionResult> => exclusive(input.threadId, async () => {
      if (Buffer.byteLength(JSON.stringify(input.args), "utf8") > 16384) throw new Error("Arguments exceed 16 KiB.")
      const { library, item } = await current(input)
      const ready = await prepare(library, item)
      await verify(ready.library, ready.item)
      const confirmed = await current({ ...input, revision: ready.item.revision })
      const data = await invokeWorkflow(confirmed.library.location, "run", input.name, input.args)
      return { message: "Started " + input.name, runId: String(data.runId), data }
    }),
    status: async ({ threadId, runId }: { threadId: string; runId: string }) => {
      const data = await invokeWorkflow(await locate(bb, threadId), "status", runId)
      return { message: String(data.status ?? "Status received"), data, runId }
    },
  }
}

export default function plugin(bb: BbPluginApi) {
  const { saveDraft, ...service } = createService(bb)
  bb.rpc.register(rpcContract, service)
  registerCli(bb, { ...service, saveDraft })
  bb.agents.registerTool({
    name: "workflow_library_save",
    description: "Create a NEW reusable BB JavaScript workflow on this thread’s machine. Save it in the personal library, install dependencies in the current workspace and validate without running. Never overwrites edits. Use only for requested reusable workflows, with no secrets.",
    parameters: {
      type: "object", additionalProperties: false, required: ["name", "source"],
      properties: {
        name: { type: "string", description: "Lowercase kebab-case name matching meta.name, without .js" },
        source: { type: "string", description: "Complete native BB workflow JavaScript with literal exported meta" },
      },
    },
    presentation: { label: { pending: "Saving workflow", completed: "Workflow Library" } },
    async execute(input, { threadId, signal }) {
      const { name, source } = z.object({ name: z.string().min(1).max(64), source: z.string().min(1).max(524288) }).strict().parse(input)
      const result = await saveDraft({ name, source, threadId }, true, signal)
      return JSON.stringify(result)
    },
  })
  bb.agents.configure(({ host, environment }) => host && environment?.path ? {
    tools: ["workflow_library_save"], skills: ["workflow-library"],
    instructions: "For reusable BB workflow creation, use workflow_library_save and the workflow-library skill. For existing library workflows use bb workflow-library. Respect project-only requests and never start a run solely because creation was requested.",
  } : { tools: [], skills: [] })
}
