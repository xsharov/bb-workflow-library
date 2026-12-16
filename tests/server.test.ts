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
  type Cli = Parameters<BbPluginApi["cli"]["register"]>[0]
  let command!: Cli
  const bb = {
    server: { loopbackBaseUrl: "http://127.0.0.1:8123", experimental_dataDir: "/server" },
    rpc: { register: vi.fn() },
    cli: { register(value: Cli) { command = value } },
    sdk: {
      threads: { get: async () => ({ environmentId: "env", projectId: "project" }) },
      environments: { get: async () => ({ status: "ready", hostId: "machine", path: "/workspace", projectId: "project" }) },
      hosts: {
        directory: async () => ({ directory: "/home", entries: [...index.keys()].map(name => ({ name: name + ".js", kind: "file" })) }),
        pathsExist: async ({ paths }: {paths:string[]}) => ({ existence: Object.fromEntries(paths.map(f => [f, !f.endsWith(".js") || local.has(f)])) }),
      },
      files: {
        read: async ({ path }: {path:string}) => {
          const content = local.get(path) ?? index.get(path.split("/").at(-1)!.slice(0, -3))!
          return { content, contentEncoding: "utf8", sha256: hash(content), sizeBytes: Buffer.byteLength(content) }
        },
        write: async ({ path, content }: {path:string; content:string}) => {
          local.set(path, content)
          return { outcome: "written", sha256: hash(content) }
        },
      },
    },
  } as unknown as BbPluginApi
  const hash = (s: string) => createHash("sha256").update(s).digest("hex")
  plugin(bb)
  invoke.mockReset().mockResolvedValue({ valid: true, runId: "wfr_example" })
  return { command, local, cli: (...argv: string[]) => command.run(argv, { threadId: "thread" }) }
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
    expect((await cli("run", "parent")).exitCode).toBe(1)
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
