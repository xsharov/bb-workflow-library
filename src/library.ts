import { createHash } from "node:crypto"
import { posix, win32 } from "node:path"
import type { BbPluginApi } from "@get-bb/plugin-sdk"
import type { Catalog, Detail, Entry } from "./contract"
import { inspectWorkflow, isWorkflowName, MAX_WORKFLOW_BYTES, planWorkflow, type InspectedWorkflow } from "./core"
import type { WorkflowContext } from "./runner"

export type Location = WorkflowContext & { hostId: string; workspace: string; root: string }
type File = Detail["files"][number]
type Snapshot = { definition: InspectedWorkflow; file: File; sha: string | null }
const paths = (path: string) => win32.isAbsolute(path) && !path.startsWith("/") ? win32 : posix
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
const errorText = (error: unknown) => error instanceof Error ? error.message : "Could not read the file"

export async function locate(bb: BbPluginApi, threadId: string): Promise<Location> {
  const thread = await bb.sdk.threads.get({ threadId })
  const { projectId, environmentId } = thread
  if (!projectId || !environmentId || thread.archivedAt || thread.deletedAt || thread.visibility === "hidden") {
    throw new Error("Choose an open project thread.")
  }
  const env = await bb.sdk.environments.get({ environmentId })
  if (env.status !== "ready" || !env.path || !env.hostId || env.projectId !== projectId) {
    throw new Error("Wait for the project environment to become ready.")
  }
  const { directory } = await bb.sdk.hosts.directory({ hostId: env.hostId })
  const p = paths(directory)
  const absolute = (value: string) => p === win32
    ? /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(value)
    : posix.isAbsolute(value)
  if (!absolute(directory) || !absolute(env.path)) throw new Error("The machine did not return absolute paths.")
  return {
    projectId, environmentId, threadId, workspace: env.path, hostId: env.hostId,
    root: p.join(directory, "agent-kit", "workflows"),
    serverUrl: bb.server.loopbackBaseUrl, dataDir: bb.server.experimental_dataDir,
  }
}

export class Library {
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly failures = new Map<string, string>()
  private readonly definitions = new Map<string, InspectedWorkflow>()
  constructor(private readonly bb: BbPluginApi, readonly location: Location) {}

  private projectPath(name: string) {
    const { workspace } = this.location
    return paths(workspace).join(workspace, ".bb", "workflows", name + ".js")
  }

  private async read(path: string, rootPath: string) {
    const result = await this.bb.sdk.files.read({ path, rootPath, hostId: this.location.hostId })
    if (result.sizeBytes > MAX_WORKFLOW_BYTES) throw new Error("File exceeds the BB limit of 512 KiB.")
    if (result.contentEncoding !== "utf8" || digest(result.content) !== result.sha256) {
      throw new Error("Only complete UTF-8 workflow files are supported.")
    }
    return result
  }

  private async load(name: string, installed: boolean) {
    const { root, workspace } = this.location
    if (!isWorkflowName(name)) throw new Error("Use a lowercase kebab-case filename ending in .js.")
    const src = await this.read(paths(root).join(root, name + ".js"), root)
    const definition = inspectWorkflow(name, src.content)
    const local = installed ? await this.read(this.projectPath(name), workspace) : null
    const state = !local ? "missing" : local.sha256 === src.sha256 ? "ready" : "changed"
    const file: File = { name, source: src.content, existing: local?.content ?? null, state }
    this.snapshots.set(name, { definition, file, sha: local?.sha256 ?? null })
    this.definitions.set(name, definition)
  }

  private entry(name: string): Entry {
    const item = this.snapshots.get(name)
    const description = item?.definition.description ?? ""
    const dependencies = item?.definition.dependencies ?? []
    try {
      if (!item) throw new Error(this.failures.get(name) ?? "Workflow not found.")
      const plan = planWorkflow(name, this.definitions)
      const states = plan.map(id => this.snapshots.get(id)!.file.state)
      const state = states.includes("changed") ? "changed" : states.includes("missing") ? "missing" : "ready"
      return { name, description, dependencies, state }
    } catch (error) {
      return { name, description, dependencies, state: "invalid", error: errorText(error) }
    }
  }

  async catalog(): Promise<Catalog> {
    const { hostId, root, workspace } = this.location
    this.snapshots.clear()
    this.failures.clear()
    this.definitions.clear()
    const exists = await this.bb.sdk.hosts.pathsExist({ hostId, paths: [root] })
    if (exists.existence[root] === false) return { root, workspace, items: [] }
    const { entries } = await this.bb.sdk.hosts.directory({ hostId, path: root })
    const names = entries.filter(e => e.kind === "file" && e.name.endsWith(".js") && !e.name.startsWith("."))
      .map(e => e.name.slice(0, -3)).sort()
    if (names.length > 256) throw new Error("The library contains over 256 files. Move unused workflows to a subfolder.")
    for (let i = 0; i < names.length; i += 8) {
      const batch = names.slice(i, i + 8)
      const files = batch.filter(isWorkflowName).map(id => this.projectPath(id))
      const { existence } = files.length ? await this.bb.sdk.hosts.pathsExist({ hostId, paths: files }) : { existence: {} as Record<string, boolean> }
      await Promise.all(batch.map(async name => {
        try {
          if (!isWorkflowName(name)) throw new Error("Use lowercase kebab-case names without reserved device names.")
          const present = existence[this.projectPath(name)]
          if (typeof present !== "boolean") throw new Error("Could not check the project file on this machine.")
          await this.load(name, present)
        } catch (error) {
          this.failures.set(name, errorText(error))
        }
      }))
    }
    return { root, workspace, items: names.map(name => this.entry(name)) }
  }

  detail(name: string): Detail {
    const entry = this.entry(name)
    if (entry.error || entry.state === "invalid") throw new Error(entry.error)
    const { sample, inputSchema } = this.snapshots.get(name)!.definition
    const files = planWorkflow(name, this.definitions).map(id => this.snapshots.get(id)!.file)
    const { hostId, environmentId, threadId, workspace } = this.location
    const revision = digest(JSON.stringify([hostId, environmentId, threadId, workspace, files]))
    return { ...entry, sample, inputSchema, files, revision }
  }

  async install(name: string, revision: string, overwrite: boolean) {
    const item = this.detail(name)
    if (item.revision !== revision) throw new Error("The source or project changed. Refresh and review the files again.")
    if (!overwrite && item.state === "changed") throw new Error("Review changed project files and confirm replacement.")
    const written: string[] = []
    const { hostId, workspace } = this.location
    for (const file of item.files) {
      if (file.state === "ready") continue
      try {
        const result = await this.bb.sdk.files.write({
          hostId, rootPath: workspace, path: this.projectPath(file.name), content: file.source,
          contentEncoding: "utf8", createParents: true, expectedSha256: this.snapshots.get(file.name)!.sha,
        })
        if (result.outcome === "conflict") throw new Error("Project file changed during installation.")
        if (result.sha256 !== digest(file.source)) throw new Error("Written file differs from source.")
        written.push(file.name)
      } catch (error) {
        const prior = written.length ? " Installed so far: " + written.join(", ") + "." : ""
        throw new Error(file.name + ".js — " + errorText(error) + prior + " Refresh before retrying.")
      }
    }
    return { message: written.length ? "Installed " + written.join(", ") : "Already installed", data: { written } }
  }
}
