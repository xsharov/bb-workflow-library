import { createHash } from "node:crypto"
import { posix, win32 } from "node:path"
import type { BbPluginApi } from "@get-bb/plugin-sdk"
import { describe, expect, it, vi } from "vitest"
import { Library, locate } from "../src/library"

const digest = (content: string) => createHash("sha256").update(content).digest("hex")
const child = 'export const meta = {name:"collect", description:"Collect labels"}; return args.labels'
const parent = `export const meta = {
  name:"sort", description:"Order labels",
  inputSchema:{type:"object",properties:{labels:{type:"array",items:{type:"string"}}}}
}
const labels = await workflow("collect", args)
return labels.sort()`

type Read = { hostId: string; path: string; rootPath: string }
type Write = Read & { content: string; expectedSha256: string | null }

function fixture(windows = false) {
  const paths = windows ? win32 : posix
  const home = windows ? "C:\\Users\\Demo" : "/Users/demo"
  const workspace = windows ? "D:\\Project files\\example" : "/Volumes/Project files/example"
  const root = paths.join(home, "agent-kit", "workflows")
  const projectFolder = paths.join(workspace, ".bb", "workflows")
  const project = (name: string) => paths.join(projectFolder, name + ".js")
  const source = (name: string) => paths.join(root, name + ".js")
  const files = new Map([[source("collect"), child], [source("sort"), parent]])
  const entries: { name: string; kind: string }[] = []
  const folders = new Set([root])
  const baselines = new Map<string, string>()
  const kv = {
    get: vi.fn(async (key: string) => baselines.get(key)),
    set: vi.fn(async (key: string, value: string) => { baselines.set(key, value) }),
  }
  const thread = { projectId: "project", environmentId: "env", visibility: "visible", archivedAt: null, deletedAt: null }
  const environment = { projectId: "project", hostId: "remote", path: workspace, status: "ready" }
  const filesIn = (folder: string) => [...files.keys()].filter(file => paths.dirname(file) === folder)
  const directory = vi.fn(async ({ path }: { path?: string; hostId: string }) => {
    if (!path) return { directory: home, entries: [] }
    const filesHere = filesIn(path).map(file => ({ name: paths.basename(file), kind: "file" }))
    return { directory: path, entries: path === root ? [...filesHere, ...entries] : filesHere }
  })
  const pathsExist = vi.fn(async ({ paths }: { hostId: string; paths: string[] }) => ({
    existence: Object.fromEntries(paths.map(path => [path, folders.has(path) || filesIn(path).length > 0])),
  }))
  const mkdir = vi.fn(async ({ path }: { path: string }) => { folders.add(path) })
  const read = vi.fn(async ({ path }: Read) => {
    const content = files.get(path)
    if (content === undefined) throw new Error("Missing file")
    return { content, contentEncoding: "utf8", sha256: digest(content), sizeBytes: Buffer.byteLength(content) }
  })
  const write = vi.fn(async ({ path, content, expectedSha256 }: Write) => {
    const current = files.get(path)
    if ((current === undefined ? null : digest(current)) !== expectedSha256) return { outcome: "conflict" }
    files.set(path, content)
    folders.add(paths.dirname(path))
    return { outcome: "written", sha256: digest(content) }
  })
  const bb = {
    server: { loopbackBaseUrl: "http://127.0.0.1:1234/", experimental_dataDir: "/server/.bb" },
    storage: { kv },
    sdk: {
      threads: { get: async () => thread },
      environments: { get: async () => environment },
      hosts: { directory, pathsExist },
      files: { read, write, mkdir },
    },
  } as unknown as BbPluginApi
  async function open(id = "active") {
    return new Library(bb, await locate(bb, id))
  }
  async function scan(id?: string) {
    const library = await open(id)
    await library.catalog()
    return library
  }
  return {
    bb, thread, environment, directory, pathsExist, read, write, files, entries, project, source, root, workspace, open,
    projectFolder, baselines, kv, folders, home, mkdir, scan,
  }
}

describe("thread location", () => {
  it.each([false, true])("resolves the selected host, home and workspace (Windows: %s)", async windows => {
    const f = fixture(windows)
    const location = await locate(f.bb, "active")
    expect(location).toMatchObject({
      projectId: "project", environmentId: "env", hostId: "remote", threadId: "active",
      dataDir: "/server/.bb", workspace: f.workspace,
      root: windows ? "C:\\Users\\Demo\\agent-kit\\workflows" : "/Users/demo/agent-kit/workflows",
    })
    expect(f.directory).toHaveBeenCalledWith({ hostId: "remote" })
  })

  it.each([{ visibility: "hidden" }, { archivedAt: 123 }, { deletedAt: 456 }, { projectId: null }, { environmentId: null }])(
    "rejects ineligible threads %j", async change => {
      const f = fixture()
      Object.assign(f.thread, change)
      await expect(f.open()).rejects.toThrow("open project thread")
      expect(f.directory).not.toHaveBeenCalled()
    },
  )

  it.each([{ projectId: "another" }, { status: "starting" }, { path: null }, { hostId: null }])(
    "rejects unrelated or unready environments %j", async change => {
      const f = fixture()
      Object.assign(f.environment, change)
      await expect(f.open()).rejects.toThrow("environment")
      expect(f.directory).not.toHaveBeenCalled()
    },
  )

  it("rejects a relative project path before accessing files", async () => {
    const f = fixture()
    f.environment.path = "relative/project"
    await expect(f.open()).rejects.toThrow("absolute paths")
    expect(f.read).not.toHaveBeenCalled()
  })
})

describe("library scan and installation", () => {
  it.each([false, true])("installs a dependency first and leaves identical project files alone (Windows: %s)", async windows => {
    const f = fixture(windows)
    const library = await f.open()
    const catalog = await library.catalog()
    expect(catalog.items.map(item => [item.name, item.state])).toEqual([["collect", "missing"], ["sort", "missing"]])
    expect(f.directory).toHaveBeenCalledWith({ hostId: "remote", path: f.root })
    expect(f.read).toHaveBeenCalledWith({ hostId: "remote", rootPath: f.root, path: f.source("collect") })
    const preview = library.detail("sort")
    expect(preview.dependencies).toEqual(["collect"])
    expect(preview.sample).toEqual({ labels: [] })
    expect(preview.files.map(file => file.name)).toEqual(["collect", "sort"])
    expect(f.write).not.toHaveBeenCalled()
    const result = await library.install("sort", preview.revision, false)
    expect(result.data.written).toEqual(["collect", "sort"])
    for (const [index, name, content] of [[1, "collect", child], [2, "sort", parent]] as const) {
      expect(f.write).toHaveBeenNthCalledWith(index, {
        hostId: "remote", path: f.project(name), rootPath: f.workspace, content, expectedSha256: null,
        contentEncoding: "utf8", createParents: true,
      })
    }
    await library.catalog()
    const current = library.detail("sort")
    expect(current.state).toBe("ready")
    expect(current.revision).not.toEqual(preview.revision)
    expect((await library.install("sort", current.revision, false)).data.written).toEqual([])
    expect(f.write).toHaveBeenCalledTimes(2)
  })

  it("requires explicit consent for changed dependencies and writes with their observed hash", async () => {
    const f = fixture()
    const edited = child + "\n// local edit"
    f.files.set(f.project("collect"), edited)
    const library = await f.open()
    await library.catalog()
    const detail = library.detail("sort")
    expect(detail.state).toBe("conflict")
    expect(detail.files[0].existing).toBe(edited)
    await expect(library.install("sort", detail.revision, false)).rejects.toThrow("confirm")
    expect(f.write).not.toHaveBeenCalled()
    await library.install("sort", detail.revision, true)
    expect(f.write).toHaveBeenNthCalledWith(1, expect.objectContaining({ expectedSha256: digest(edited) }))
    expect(f.files.get(f.project("collect"))).toBe(child)
  })

  it.each(["source", "project", "thread", "host"])("invalidates replacement consent after a %s change", async change => {
    const f = fixture()
    f.files.set(f.project("collect"), "edited")
    const first = await f.open()
    await first.catalog()
    const { revision } = first.detail("sort")
    if (change === "source") f.files.set(f.source("collect"), child + "\n")
    if (change === "project") f.files.set(f.project("collect"), "edited again")
    if (change === "host") f.environment.hostId = "new-host"
    const second = await f.open(change === "thread" ? "another" : "active")
    await second.catalog()
    await expect(second.install("sort", revision, true)).rejects.toThrow("Refresh")
    expect(f.write).not.toHaveBeenCalled()
  })

  it("refuses a concurrent edit after confirmation without trying to install its dependent", async () => {
    const f = fixture()
    f.files.set(f.project("collect"), "reviewed")
    const library = await f.open()
    await library.catalog()
    const { revision } = library.detail("sort")
    f.files.set(f.project("collect"), "new edit")
    await expect(library.install("sort", revision, true)).rejects.toThrow("changed during installation")
    expect(f.files.get(f.project("collect"))).toBe("new edit")
    expect(f.files.has(f.project("sort"))).toBe(false)
  })

  it("preserves a concurrently created file and lists prior writes when installation is partial", async () => {
    const f = fixture()
    const library = await f.open()
    await library.catalog()
    f.files.set(f.project("sort"), "created separately")
    await expect(library.install("sort", library.detail("sort").revision, false)).rejects.toThrow("Installed so far: collect")
    expect(f.files.get(f.project("sort"))).toBe("created separately")
    expect(f.files.get(f.project("collect"))).toBe(child)
  })

  it("reports a mismatched write hash", async () => {
    const f = fixture()
    const library = await f.open()
    await library.catalog()
    f.write.mockResolvedValueOnce({ outcome: "written", sha256: digest("truncated") })
    await expect(library.install("sort", library.detail("sort").revision, false)).rejects.toThrow("differs")
    expect(f.write).toHaveBeenCalledTimes(1)
  })

  it("does not read invalid filenames, hidden files, directories or unrelated extensions", async () => {
    const f = fixture()
    f.entries.push({ name: "folder.js", kind: "directory" })
    for (const name of ["bad_name.js", "nul.js", ".ignored.js", "notes.md"]) f.entries.push({ name, kind: "file" })
    const library = await f.open()
    const { items } = await library.catalog()
    expect(items.filter(item => item.state === "invalid").map(item => item.name)).toEqual(["bad_name", "nul"])
    expect(items).toHaveLength(4)
    expect(f.read).toHaveBeenCalledTimes(2)
    expect(() => library.detail("nul")).toThrow("kebab-case")
  })

  it.each([
    ["too large", { sizeBytes: 524289 }],
    ["binary", { contentEncoding: "base64" }],
    ["incomplete", { sha256: digest("other") }],
  ] as const)("isolates a %s dependency and invalidates workflows that require it", async (_, problem) => {
    const f = fixture()
    f.read.mockResolvedValueOnce({
      content: child, sizeBytes: Buffer.byteLength(child), sha256: digest(child), contentEncoding: "utf8", ...problem,
    })
    const library = await f.open()
    const { items } = await library.catalog()
    expect(items.map(item => item.state)).toEqual(["invalid", "invalid"])
    expect(() => library.detail("sort")).toThrow("collect")
    expect(f.write).not.toHaveBeenCalled()
  })

  it("clears cached contents when the library disappears", async () => {
    const f = fixture()
    const library = await f.open()
    await library.catalog()
    f.folders.delete(f.root)
    f.files.clear()
    expect((await library.catalog()).items).toEqual([])
    expect(() => library.detail("sort")).toThrow("not found")
  })

  it("bounds the size of a scan before reading sources", async () => {
    const f = fixture()
    for (let i = 0; i < 255; i++) f.entries.push({ name: `task-${i}.js`, kind: "file" })
    await expect((await f.open()).catalog()).rejects.toThrow("256")
    expect(f.read).not.toHaveBeenCalled()
  })
})

describe.each([
  { platform: "macOS", windows: false },
  { platform: "Windows", windows: true },
])("shared and project workflows on $platform", ({ windows }) => {
  function localOnly() {
    const f = fixture(windows)
    f.files.clear()
    f.folders.clear()
    f.files.set(f.project("collect"), child)
    f.files.set(f.project("sort"), parent)
    return f
  }

  it("creates a new library on the execution machine and saves one file without writing to the project", async () => {
    const f = fixture(windows)
    f.files.clear()
    f.folders.clear()
    const library = await f.scan()
    await library.save("collect", child)
    expect(f.mkdir).toHaveBeenCalledWith({
      hostId: "remote", rootPath: f.home, path: f.root, recursive: true,
    })
    expect(f.write).toHaveBeenCalledWith({
      hostId: "remote", rootPath: f.root, path: f.source("collect"), content: child,
      contentEncoding: "utf8", createParents: true, expectedSha256: null,
    })
    expect(f.files.has(f.project("collect"))).toBe(false)
    const refreshed = await f.scan()
    await expect(refreshed.save("collect", child + "\n")).rejects.toThrow("Already")
    expect(f.files.get(f.source("collect"))).toBe(child)
    expect(f.write).toHaveBeenCalledTimes(1)
    expect(refreshed.detail("collect").state).toBe("missing")
  })

  it("accepts a project draft only from a relative JavaScript path", async () => {
    const f = fixture(windows)
    const library = await f.open()
    const draft = (windows ? win32 : posix).join(f.workspace, "notes", "draft.js")
    f.files.set(draft, child)
    for (const file of ["../draft.js", "..\\x.js", "/x.js", "C:\\draft.js", "\\\\host\\a.js", "x.js:secret.js", "x.txt"]) {
      await expect(library.readDraft(file)).rejects.toThrow("relative")
    }
    expect(f.read).not.toHaveBeenCalled()
    expect(await library.readDraft("./notes/draft.js")).toBe(child)
    expect(f.read).toHaveBeenCalledWith({ hostId: "remote", rootPath: f.workspace, path: draft })
  })

  it("refuses malformed or orphaned new sources, mismatched names and collisions with local drafts", async () => {
    const f = localOnly()
    f.files.delete(f.project("sort"))
    const library = await f.scan()
    await expect(library.save("other", child)).rejects.toThrow("filename")
    await expect(library.save("bad", "return 1")).rejects.toThrow("meta")
    await expect(library.save("collect", child + "\n")).rejects.toThrow("different project")
    await expect(library.save("sort", parent)).rejects.toThrow("collect")
    expect(f.mkdir).not.toHaveBeenCalled()
    expect(f.write).not.toHaveBeenCalled()
  })

  it("honors a concurrently created library file during save", async () => {
    const f = fixture(windows)
    f.files.delete(f.source("collect"))
    const library = await f.scan()
    f.files.set(f.source("collect"), "concurrent creation")
    await expect(library.save("collect", child)).rejects.toThrow("changed during")
    expect(f.files.get(f.source("collect"))).toBe("concurrent creation")
    expect(f.baselines.size).toBe(0)
  })

  it("imports project-only dependencies in order, using create-only writes scoped to the shared folder", async () => {
    const f = localOnly()
    const library = await f.scan()
    expect(f.pathsExist).toHaveBeenCalledWith({ hostId: "remote", paths: [f.root, f.projectFolder] })
    expect(f.directory).toHaveBeenCalledWith({ hostId: "remote", path: f.projectFolder })
    expect(f.directory).not.toHaveBeenCalledWith({ hostId: "remote", path: f.root })
    const { state, revision } = library.detail("sort")
    expect(state).toBe("local")
    const result = await library.transfer("import", "sort", revision, false)
    expect(result.data.written).toEqual(["collect", "sort"])
    expect(f.mkdir).toHaveBeenCalledTimes(1)
    expect(f.write.mock.calls.map(([call]) => call)).toEqual(["collect", "sort"].map(name => ({
      hostId: "remote", path: f.source(name), rootPath: f.root, expectedSha256: null,
      content: f.files.get(f.project(name)), createParents: true, contentEncoding: "utf8",
    })))
    expect([...f.baselines.values()]).toEqual([digest(child), digest(parent)])
    expect((await f.scan()).detail("sort").state).toBe("ready")
  })

  it("shares a baseline across threads but isolates machine identities", async () => {
    const f = fixture(windows)
    f.files.set(f.project("collect"), child)
    await f.scan("author")
    expect([...f.baselines.values()]).toEqual([digest(child)])
    f.files.set(f.project("collect"), child + "\n")
    expect((await f.scan("reviewer")).detail("collect").state).toBe("changed")
    f.environment.hostId = "different-device"
    expect((await f.scan("author")).detail("collect").state).toBe("conflict")
  })

  it("preflights the entire import even when overwrite is true", async () => {
    const f = localOnly()
    f.files.set(f.source("sort"), parent + " ")
    const library = await f.scan()
    const detail = library.detail("sort")
    await expect(library.transfer("import", "sort", detail.revision, true)).rejects.toThrow("Import cannot replace")
    expect(f.write).not.toHaveBeenCalled()
    expect(f.files.has(f.source("collect"))).toBe(false)
  })

  it("publishes only edited project files and pulls only clean upstream changes", async () => {
    const f = fixture(windows)
    const library = await f.scan()
    await library.install("sort", library.detail("sort").revision, false)
    f.write.mockClear()
    const local = child + "\n"
    const upstream = parent + " "
    f.files.set(f.project("collect"), local)
    await library.catalog()
    const edited = library.detail("sort")
    expect(edited.state).toBe("changed")
    await expect(library.transfer("update", "sort", edited.revision, false)).rejects.toThrow("confirm")
    await library.transfer("publish", "sort", edited.revision, false)
    expect(f.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: f.source("collect"), rootPath: f.root, content: local, expectedSha256: digest(child),
    }))
    f.write.mockClear()
    f.files.set(f.source("sort"), upstream)
    await library.catalog()
    const newer = library.detail("sort")
    expect(newer.state).toBe("update")
    await expect(library.transfer("publish", "sort", newer.revision, false)).rejects.toThrow("confirm")
    await library.transfer("update", "sort", newer.revision, false)
    expect(f.write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: f.project("sort"), rootPath: f.workspace, content: upstream, expectedSha256: digest(parent),
    }))
    expect((await f.scan()).detail("sort").state).toBe("ready")
    expect([...f.baselines.values()].sort()).toEqual([digest(local), digest(upstream)].sort())
  })

  it("requires reviewed replacement after both sides diverge and rejects stale consent", async () => {
    const f = fixture(windows)
    f.files.set(f.project("collect"), child)
    const library = await f.scan()
    f.files.set(f.source("collect"), child + " ")
    f.files.set(f.project("collect"), child + "\n")
    await library.catalog()
    const old = library.detail("collect")
    expect(old.state).toBe("conflict")
    await expect(library.transfer("publish", "collect", old.revision, false)).rejects.toThrow("confirm")
    await expect(library.transfer("update", "collect", old.revision, false)).rejects.toThrow("confirm")
    f.files.set(f.source("collect"), child + "  ")
    await library.catalog()
    await expect(library.transfer("publish", "collect", old.revision, true)).rejects.toThrow("Refresh")
    expect(f.write).not.toHaveBeenCalled()
    await library.transfer("publish", "collect", library.detail("collect").revision, true)
    expect(f.files.get(f.source("collect"))).toBe(child + "\n")
  })

  it.each(["publish", "update"] as const)("rechecks the %s source after the preview", async mode => {
    const f = fixture(windows)
    f.files.set(f.project("collect"), child + " ")
    const library = await f.scan()
    const from = mode === "publish" ? f.project : f.source
    f.files.set(from("collect"), child + "changed")
    await expect(library.transfer(mode, "collect", library.detail("collect").revision, true)).rejects.toThrow("Refresh")
    expect(f.write).not.toHaveBeenCalled()
    expect(f.baselines.size).toBe(0)
  })

  it.each(["delete", "edit"] as const)("preserves a concurrent library target %s", async mutation => {
    const f = fixture(windows)
    f.files.set(f.project("collect"), child + " ")
    const library = await f.scan()
    if (mutation === "delete") f.files.delete(f.source("collect"))
    else f.files.set(f.source("collect"), "other")
    await expect(library.transfer("publish", "collect", library.detail("collect").revision, true)).rejects.toThrow("changed during")
    expect(f.files.get(f.source("collect"))).toBe(mutation === "delete" ? undefined : "other")
    expect(f.baselines.size).toBe(0)
  })

  it("stops a partial import when another process creates the parent", async () => {
    const f = localOnly()
    const library = await f.scan()
    f.files.set(f.source("sort"), "other")
    await expect(library.transfer("import", "sort", library.detail("sort").revision, false)).rejects.toThrow("Published so far: collect")
    expect(f.files.get(f.source("sort"))).toBe("other")
    expect(f.files.get(f.source("collect"))).toBe(child)
    expect([...f.baselines.values()]).toEqual([digest(child)])
  })

  it("prevents transfers to or from unreadable and invalid local files", async () => {
    const f = localOnly()
    f.files.set(f.project("broken"), "return 1")
    f.files.set(f.project("nul"), "ignored")
    const library = await f.scan()
    expect(() => library.detail("broken")).toThrow("meta")
    expect(() => library.detail("nul")).toThrow("kebab-case")
    expect(f.read.mock.calls.map(([item]) => item.path)).not.toContain(f.project("nul"))
    f.read.mockRejectedValueOnce(new Error("storage offline"))
    await library.catalog()
    expect(() => library.detail("broken")).toThrow("storage offline")
    expect(f.write).not.toHaveBeenCalled()
  })
})

describe("transfer boundaries", () => {
  it("does not commit a parent after a matching child changed", async () => {
    const f = fixture()
    f.files.set(f.project("collect"), child)
    const view = await f.scan()
    const { revision } = view.detail("sort")
    f.files.set(f.project("collect"), child + " ")
    await expect(view.install("sort", revision, false)).rejects.toThrow("Refresh")
    expect(f.write).not.toHaveBeenCalled()
  })

  it("blocks an incomplete transfer before hitting the project folder limit", async () => {
    const f = fixture()
    for (let i = 0; i < 255; i++) f.files.set(f.project("item-" + i), "return 0")
    const view = await f.scan()
    await expect(view.install("sort", view.detail("sort").revision, false)).rejects.toThrow("256")
    expect(f.write).not.toHaveBeenCalled()
  })

  it("protects a full library from new saves", async () => {
    const f = fixture()
    for (let i = 0; i < 254; i++) f.files.set(f.source("item-" + i), "return 0")
    const view = await f.scan()
    await expect(view.save("new-one", child.replace("collect", "new-one"))).rejects.toThrow("256")
    expect(f.write).not.toHaveBeenCalled()
  })
})
