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
  const project = (name: string) => paths.join(workspace, ".bb", "workflows", name + ".js")
  const source = (name: string) => paths.join(root, name + ".js")
  const files = new Map([[source("collect"), child], [source("sort"), parent]])
  const entries = ["sort", "collect"].map(name => ({ name: name + ".js", kind: "file" }))
  const thread = { projectId: "project", environmentId: "env", visibility: "visible", archivedAt: null, deletedAt: null }
  const environment = { projectId: "project", hostId: "remote", path: workspace, status: "ready" }
  const directory = vi.fn(async ({ path }: { path?: string; hostId: string }) =>
    path ? { directory: root, entries } : { directory: home, entries: [] })
  const pathsExist = vi.fn(async ({ paths }: { hostId: string; paths: string[] }) => ({
    existence: Object.fromEntries(paths.map(path => [path, path === root || files.has(path)])),
  }))
  const read = vi.fn(async ({ path }: Read) => {
    const content = files.get(path)
    if (content === undefined) throw new Error("Missing file")
    return { content, contentEncoding: "utf8", sha256: digest(content), sizeBytes: Buffer.byteLength(content) }
  })
  const write = vi.fn(async ({ path, content, expectedSha256 }: Write) => {
    const current = files.get(path)
    if ((current === undefined ? null : digest(current)) !== expectedSha256) return { outcome: "conflict" }
    files.set(path, content)
    return { outcome: "written", sha256: digest(content) }
  })
  const bb = {
    server: { loopbackBaseUrl: "http://127.0.0.1:1234/", experimental_dataDir: "/server/.bb" },
    sdk: {
      threads: { get: async () => thread },
      environments: { get: async () => environment },
      hosts: { directory, pathsExist },
      files: { read, write },
    },
  } as unknown as BbPluginApi
  async function open(id = "active") {
    return new Library(bb, await locate(bb, id))
  }
  return { bb, thread, environment, directory, pathsExist, read, write, files, entries, project, source, root, workspace, open }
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
    expect(detail.state).toBe("changed")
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
    f.pathsExist.mockResolvedValueOnce({ existence: { [f.root]: false } })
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
