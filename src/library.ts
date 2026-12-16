import { createHash } from "node:crypto"
import { posix, win32 } from "node:path"
import type { BbPluginApi } from "@get-bb/plugin-sdk"
import type { Catalog, Detail, ActionResult } from "./contract"
import { inspectWorkflow, isWorkflowName, MAX_WORKFLOW_BYTES } from "./core"
import { SyncPlan, type Pair } from "./core/sync"
import type { WorkflowContext } from "./runner"

export type Location = WorkflowContext & { hostId: string; workspace: string; root: string }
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

type Direction = "pull" | "push"
type Mode = "install" | "update" | "import" | "publish"
const stale = "The source or project changed. Refresh and review the files again."

export class Library {
  private readonly pairs = new Map<string, Pair>()
  private readonly identity: string
  private readonly projectFolder: string
  private readonly basePrefix: string
  private plan?: SyncPlan
  private rootExists = false
  private libraryCount = 0
  private projectCount = 0

  constructor(private readonly bb: BbPluginApi, readonly location: Location) {
    const { hostId, workspace, environmentId, threadId, root } = location
    const p = paths(workspace)
    this.projectFolder = p.join(workspace, ".bb", "workflows")
    this.identity = JSON.stringify([hostId, workspace, environmentId, threadId, root])
    this.basePrefix = "sync/" + digest(JSON.stringify([hostId, p.normalize(workspace), root])) + "/"
  }

  private path(name: string, library: boolean) {
    if (!isWorkflowName(name)) throw new Error("Use a non-reserved lowercase kebab-case name.")
    const folder = library ? this.location.root : this.projectFolder
    return paths(folder).join(folder, name + ".js")
  }

  private async read(path: string, rootPath: string) {
    const result = await this.bb.sdk.files.read({ path, rootPath, hostId: this.location.hostId })
    if (result.sizeBytes > MAX_WORKFLOW_BYTES) throw new Error("File exceeds the BB limit of 512 KiB.")
    if (result.contentEncoding !== "utf8" || digest(result.content) !== result.sha256) {
      throw new Error("Only complete UTF-8 workflow files are supported.")
    }
    return result.content
  }

  async readDraft(relative: string) {
    const { workspace } = this.location
    const parts = relative.replace(/^\.[\\/]/, "").split(/[\\/]/)
    if (!relative.endsWith(".js") || parts.some(part => !part || part === "." || part === ".." || /[:\x00-\x1f]/.test(part))) {
      throw new Error("Supply a relative .js path inside the current project folder.")
    }
    return this.read(paths(workspace).join(workspace, ...parts), workspace)
  }

  private async list(dir: string, exists: boolean) {
    if (!exists) return new Set<string>()
    const { entries } = await this.bb.sdk.hosts.directory({ hostId: this.location.hostId, path: dir })
    return new Set(entries.filter(e => e.kind === "file" && e.name.endsWith(".js") && !e.name.startsWith("."))
      .map(e => e.name.slice(0, -3)))
  }

  private async pair(name: string, shared: boolean, installed: boolean): Promise<Pair> {
    try {
      const { workspace, root } = this.location
      const [source, existing, base] = await Promise.all([
        shared ? this.read(this.path(name, true), root) : null,
        installed ? this.read(this.path(name, false), workspace) : null,
        this.bb.storage.kv.get<string>(this.basePrefix + name),
      ])
      if (source !== null && source === existing && digest(source) !== base) {
        await this.bb.storage.kv.set(this.basePrefix + name, digest(source))
      }
      return { name, source, existing, base }
    } catch (error) {
      return { name, source: null, existing: null, error: errorText(error) }
    }
  }

  async catalog(): Promise<Catalog> {
    this.pairs.clear()
    this.plan = undefined
    const { hostId, root, workspace } = this.location
    const { existence } = await this.bb.sdk.hosts.pathsExist({ hostId, paths: [root, this.projectFolder] })
    if ([root, this.projectFolder].some(path => typeof existence[path] !== "boolean")) {
      throw new Error("Could not check the workflow folders on the execution machine.")
    }
    this.rootExists = existence[root]
    const [library, project] = await Promise.all([
      this.list(root, this.rootExists), this.list(this.projectFolder, existence[this.projectFolder]),
    ])
    const names = [...new Set([...library, ...project])].sort()
    this.libraryCount = library.size
    this.projectCount = project.size
    if (library.size > 256 || project.size > 256) throw new Error("Limit each folder to 256 files. Move unused workflows to a subfolder.")
    for (let i = 0; i < names.length; i += 8) {
      const batch = names.slice(i, i + 8)
      const pairs = await Promise.all(batch.map(name => this.pair(name, library.has(name), project.has(name))))
      for (const pair of pairs) this.pairs.set(pair.name, pair)
    }
    this.plan = new SyncPlan([...this.pairs.values()], this.identity)
    return { root, workspace, items: this.plan.entries() }
  }

  detail(name: string): Detail {
    if (!this.plan) throw new Error("Refresh the catalog before selecting a workflow.")
    return this.plan.detail(name)
  }

  private async ensureRoot() {
    if (this.rootExists) return
    const { hostId, root } = this.location
    await this.bb.sdk.files.mkdir({ hostId, path: root, rootPath: paths(root).dirname(paths(root).dirname(root)), recursive: true })
    this.rootExists = true
  }

  private async write(name: string, library: boolean, content: string, previous: string | null) {
    const { hostId, root, workspace } = this.location
    if (library) await this.ensureRoot()
    const result = await this.bb.sdk.files.write({
      hostId, rootPath: library ? root : workspace, path: this.path(name, library), content,
      contentEncoding: "utf8", createParents: true, expectedSha256: previous === null ? null : digest(previous),
    })
    if (result.outcome === "conflict") {
      throw new Error(library ? "Library file changed during publication." : "Project file changed during installation.")
    }
    if (result.sha256 !== digest(content)) throw new Error("Written file differs from source.")
  }

  async save(name: string, source: string): Promise<ActionResult> {
    const old = this.pairs.get(name)
    if (old?.error) throw new Error(old.error)
    if (old?.source != null) throw new Error("Already in the library. Review the project copy and use publish to update it.")
    if (old?.existing != null && old.existing !== source) throw new Error("A different project workflow has this name. Review or import it first.")
    if (this.libraryCount >= 256) throw new Error("The library already contains 256 files.")
    inspectWorkflow(name, source)
    const next = new Map(this.pairs)
    next.set(name, { name, source, existing: old?.existing ?? null })
    const detail = new SyncPlan([...next.values()], this.identity).detail(name)
    if (detail.pullError) throw new Error(detail.pullError)
    await this.write(name, true, source, null)
    return { message: "Saved " + name + " in the library", data: { written: [name], path: this.path(name, true) } }
  }

  async install(name: string, revision: string, overwrite: boolean) {
    return this.transfer("install", name, revision, overwrite)
  }

  async transfer(mode: Mode, name: string, revision: string, overwrite: boolean) {
    const detail = this.detail(name)
    if (detail.revision !== revision) throw new Error(stale)
    const direction: Direction = mode === "import" || mode === "publish" ? "push" : "pull"
    const push = direction === "push"
    const error = push ? detail.pushError : detail.pullError
    if (error) throw new Error(error)
    const files = detail[direction].map(key => detail.files.find(f => f.name === key)!)
    const additions = files.filter(f => (push ? f.source : f.existing) === null).length
    if ((push ? this.libraryCount : this.projectCount) + additions > 256) {
      throw new Error("This transfer would exceed the 256-file limit. Move unused workflows to a subfolder.")
    }
    if (mode === "import" && files.some(f => f.source !== null && f.state !== "ready")) {
      throw new Error("Import cannot replace existing library files. Review differences and use publish.")
    }
    const risky = files.filter(f => f.state === "conflict" || f.state === (push ? "update" : "changed"))
    if (risky.length && !overwrite) {
      throw new Error("Review " + risky.map(f => f.name + ".js").join(", ") + " and confirm replacement of the " +
        (push ? "library" : "project") + " copy.")
    }
    const written: string[] = []
    const action = push ? "Published" : "Installed"
    for (const file of files) {
      const content = push ? file.existing : file.source
      const previous = push ? file.source : file.existing
      if (content === null) throw new Error(stale)
      try {
        const from = await this.read(this.path(file.name, !push), push ? this.location.workspace : this.location.root)
        if (from !== content) throw new Error(stale)
        if (file.state === "ready") {
          const to = await this.read(this.path(file.name, push), push ? this.location.root : this.location.workspace)
          if (to !== content) throw new Error(stale)
          continue
        }
        await this.write(file.name, push, content, previous)
        written.push(file.name)
        await this.bb.storage.kv.set(this.basePrefix + file.name, digest(content))
      } catch (error) {
        const prior = written.length ? " " + action + " so far: " + written.join(", ") + "." : ""
        throw new Error(file.name + ".js — " + errorText(error) + prior + " Refresh before retrying.")
      }
    }
    return { message: written.length ? action + " " + written.join(", ") : "Already synchronized", data: { written } }
  }
}
