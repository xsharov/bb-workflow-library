import { createHash } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import type { BbPluginApi } from "@get-bb/plugin-sdk"
import plugin from "../src/server"
import { rpcContract } from "../src/contract"
import { invokeWorkflow } from "../src/runner"

vi.mock("../src/runner", () => ({ invokeWorkflow: vi.fn() }))
const invoke = vi.mocked(invokeWorkflow)

function setup() {
  const index = new Map([
    ["child", 'export const meta = {name:"child", description:"Read"}; return args'],
    ["parent", 'export const meta = {name:"parent", description:"Relay",inputSchema:{type:"array"}}; return workflow("child",args)'],
  ])
  const local = new Map<string,string>()
  const kv = new Map<string,string>()
  const root = "/home/agent-kit/workflows"
  const folder = "/workspace/.bb/workflows"
  let saveTool!: {execute(input:unknown, ctx:{threadId:string;signal:AbortSignal}):Promise<string>}
  type Cli = Parameters<BbPluginApi["cli"]["register"]>[0]
  let command!: Cli
  const bb = {
    server: { loopbackBaseUrl: "http://127.0.0.1:8123", experimental_dataDir: "/server" },
    rpc: { register: vi.fn() },
    cli: { register(value: Cli) { command = value } },
    storage: { kv: { get: (key:string) => kv.get(key), set: (key:string,value:string) => kv.set(key,value) } },
    agents: { registerTool: (registration: typeof saveTool) => { saveTool = registration }, configure: vi.fn() },
    sdk: {
      threads: { get: async () => ({ environmentId: "env", projectId: "project" }) },
      environments: { get: async () => ({ status: "ready", hostId: "machine", path: "/workspace", projectId: "project" }) },
      hosts: {
        directory: async ({path}:{path?:string}) => ({ directory: path ?? "/home",
          entries: (path === root ? [...index.keys()].map(n => n + ".js")
            : [...local.keys()].filter(k => k.startsWith(folder + "/")).map(k => k.slice(folder.length + 1)))
            .map(name => ({ name, kind: "file" })) }),
        pathsExist: async ({ paths }: {paths:string[]}) => ({ existence: Object.fromEntries(paths.map(f => [f, f === root || f === folder])) }),
      },
      files: {
        read: async ({ path }: {path:string}) => {
          const content = path.startsWith(root + "/") ? index.get(path.split("/").at(-1)!.slice(0, -3)) : local.get(path)
          if (content == null) throw new Error("File not found.")
          return { content, contentEncoding: "utf8", sha256: hash(content), sizeBytes: Buffer.byteLength(content) }
        },
        write: async ({ path, content }: {path:string; content:string}) => {
          if (path.startsWith(root + "/")) index.set(path.split("/").at(-1)!.slice(0, -3), content)
          else local.set(path, content)
          return { outcome: "written", sha256: hash(content) }
        },
      },
    },
  } as unknown as BbPluginApi
  const hash = (s: string) => createHash("sha256").update(s).digest("hex")
  plugin(bb)
  invoke.mockReset().mockResolvedValue({ valid: true, runId: "wfr_example" })
  return { command, local, index, saveTool, cli: (...argv: string[]) => command.run(argv, { threadId: "thread" }) }
}

describe("workflow-library command", () => {
  it("explains usage outside a thread without accessing the server", async () => {
    const { command } = setup()
    const output = await command.run(["--help"], {})
    expect(output.stdout).toContain("bb workflow-library install")
    expect((await command.run(["list"], {})).exitCode).toBe(1)
  })

  it("installs a multi-file workflow, validates both files, then runs once with a JSON array", async () => {
    const { cli, local } = setup()
    expect((await cli("run", "parent", "--args", "[")).exitCode).toBe(1)
    expect(local.size).toBe(0)
    expect(invoke).not.toHaveBeenCalled()
    expect((await cli("install", "parent")).exitCode).toBe(0)
    expect(Array.from(local.keys())).toEqual(["/workspace/.bb/workflows/child.js", "/workspace/.bb/workflows/parent.js"])
    const item = JSON.parse((await cli("show", "parent")).stdout!)
    expect(item.sample).toEqual([])
    const run = rpcContract.run.input.parse({ threadId: "thread", revision: item.revision, name:"parent", args:[false] })
    expect((await cli("run", "parent", "--args", JSON.stringify(run.args))).exitCode).toBe(0)
    expect(invoke.mock.calls.map(call => call.slice(1))).toEqual([
      ["validate", "child"], ["validate", "parent"], ["run", "parent", [false]],
    ])
  })

  it("stops on a project edit during validation and refuses stale replacement", async () => {
    const { cli, local } = setup()
    await cli("install", "parent")
    const { revision } = JSON.parse((await cli("show", "parent")).stdout!)
    const target = "/workspace/.bb/workflows/child.js"
    invoke.mockImplementationOnce(async () => {
      local.set(target, "project content")
      return { valid: true }
    })
    expect((await cli("run", "parent")).exitCode).toBe(1)
    expect(invoke.mock.calls.some(c => c[1] === "run")).toBe(false)
    expect((await cli("install", "parent", "--replace", revision)).exitCode).toBe(1)
    expect(local.get(target)).toBe("project content")
  })
})

describe("agent creation and two-way changes", () => {
  const name = "draft"
  const source = 'export const meta = {name:"draft",description:"A reusable workflow"}\nreturn args'
  const project = "/workspace/.bb/workflows/draft.js"
  const ctx = { threadId: "thread", signal: new AbortController().signal }

  it("creates the shared workflow, installs and validates without launching any model", async () => {
    const { saveTool, index, local } = setup()
    const result = await saveTool.execute({ name, source }, ctx)
    expect(JSON.parse(result).data.validated).toBe(true)
    expect(index.get(name)).toBe(source)
    expect(local.get(project)).toBe(source)
    expect(invoke.mock.calls.map(c => c.slice(1))).toEqual([["validate", name]])
    await expect(saveTool.execute({ name, source: source + " " }, ctx)).rejects.toThrow("Already")
    expect(index.get(name)).toBe(source)
  })

  it("separates library-only saves, imports, publication, safe auto-update and conflicts", async () => {
    const { cli, index, local } = setup()
    expect((await cli("save", name, "--source-json", JSON.stringify(source))).exitCode).toBe(0)
    expect(local.has(project)).toBe(false)
    expect((await cli("run", name)).exitCode).toBe(0)
    expect(local.get(project)).toBe(source)
    index.set(name, source + " ")
    expect((await cli("run", name)).exitCode).toBe(0)
    expect(local.get(project)).toBe(source + " ")
    local.set(project, source + "  ")
    expect((await cli("run", name)).exitCode).toBe(1)
    expect((await cli("import", name)).exitCode).toBe(1)
    expect((await cli("publish", name)).exitCode).toBe(0)
    expect(index.get(name)).toBe(source + "  ")
    local.set(project, source + "    ")
    index.set(name, source + "     ")
    expect((await cli("publish", name)).exitCode).toBe(1)
    expect((await cli("update", name)).exitCode).toBe(1)
    const detail = JSON.parse((await cli("show", name)).stdout!)
    expect(detail.state).toBe("conflict")
    expect((await cli("update", name, "--replace", detail.revision)).exitCode).toBe(0)
    expect(local.get(project)).toBe(source + "     ")
    expect(invoke.mock.calls.filter(c => c[1] === "run")).toHaveLength(2)
  })

  it("imports a local-only workflow and saves a relative draft with explicit validation", async () => {
    const { cli, index, local } = setup()
    local.set(project, source)
    expect((await cli("import", name)).exitCode).toBe(0)
    expect(index.get(name)).toBe(source)
    const second = source.replace("draft", "second")
    local.set("/workspace/sample.js", second)
    expect((await cli("save", "second", "--file", "../sample.js")).exitCode).toBe(1)
    expect((await cli("save", "second", "--file", "sample.js", "--prepare")).exitCode).toBe(0)
    expect(index.get("second")).toBe(second)
    expect(invoke.mock.calls.map(c => c.slice(1))).toEqual([["validate", "second"]])
  })

  it("reports partial preparation after a validation failure and respects cancellation", async () => {
    const { saveTool, index, local } = setup()
    const cancelled = AbortSignal.abort()
    await expect(saveTool.execute({ name, source }, { ...ctx, signal: cancelled })).rejects.toThrow()
    expect(index.has(name)).toBe(false)
    invoke.mockResolvedValueOnce({valid: false})
    await expect(saveTool.execute({ name, source }, ctx)).rejects.toThrow("Setup incomplete")
    expect(local.get(project)).toBe(source)
    expect(index.get(name)).toBe(source)
    expect(invoke).toHaveBeenCalledTimes(1)
  })
})
