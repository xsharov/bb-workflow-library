import { beforeEach, describe, expect, it, vi } from "vitest"
import { invokeWorkflow } from "../src/runner"

const cli = vi.hoisted(() => ({
  platform: vi.fn(),
  readFile: vi.fn(),
  execFile: vi.fn(),
  end: vi.fn(),
}))
vi.mock("node:os", () => ({ platform: cli.platform }))
vi.mock("node:child_process", () => ({ execFile: cli.execFile }))
vi.mock("node:fs/promises", () => ({ readFile: cli.readFile }))

const context = {
  dataDir: "/Users/example/.bb",
  serverUrl: "http://127.0.0.1:4123/",
  projectId: "pr_demo",
  environmentId: "env-abc",
  threadId: "t_active",
}
const status = {
  id: "wfr_42",
  originThreadId: context.threadId,
  environmentId: context.environmentId,
  projectId: context.projectId,
  status: "running",
}
function reply(body: unknown, failure: object | null = null, stderr = "") {
  cli.execFile.mockImplementation((_file, _argv, _options, callback) => {
    queueMicrotask(() => callback(failure, typeof body === "string" ? body : JSON.stringify(body), stderr))
    return { stdin: { on: vi.fn(), end: cli.end } }
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  cli.platform.mockReturnValue("darwin")
  reply({ runId: "wfr_42", name: "compose", status: "queued" })
})

describe("native workflow launcher", () => {
  it("uses the BB launcher on macOS and sends JSON only through stdin", async () => {
    const args = { item: "line\nРусский \" --flag %foo% & ; $HOME", values: [true, false] }
    const result = await invokeWorkflow(context, "run", "compose", args)
    expect(result.runId).toBe("wfr_42")
    const [file, argv, options] = cli.execFile.mock.calls[0]
    expect(file).toBe("/Users/example/.bb/bin/bb")
    expect(argv).toEqual(["workflows", "run", "--name", "compose", "--args-stdin", "--json"])
    expect(options).toMatchObject({
      shell: false, windowsHide: true, cwd: context.dataDir, timeout: 60_000, maxBuffer: 1024 * 1024,
      env: {
        BB_SERVER_URL: "http://127.0.0.1:4123", BB_DATA_DIR: context.dataDir,
        BB_PROJECT_ID: context.projectId, BB_THREAD_ID: context.threadId, BB_ENVIRONMENT_ID: context.environmentId,
      },
    })
    expect(cli.end).toHaveBeenCalledWith(JSON.stringify(args))
  })

  it("reads Electron paths from the generated Windows launcher without invoking cmd.exe", async () => {
    cli.platform.mockReturnValue("win32")
    const dataDir = "C:\\Users\\Demo\\.bb"
    const runtime = "C:\\Program Files\\BB\\bb.exe"
    const entry = "C:\\Program Files\\BB\\100%%\\bb-app\\dist\\bb.js"
    cli.readFile.mockResolvedValue([
      "@echo off", 'set "ELECTRON_RUN_AS_NODE=1"', ":run", '"' + runtime + '" "' + entry + '" %*', "",
    ].join("\r\n"))
    reply({ valid: true })
    expect(await invokeWorkflow({ ...context, dataDir }, "validate", "test-42")).toEqual({ valid: true })
    expect(cli.readFile).toHaveBeenCalledWith(dataDir + "\\bin\\bb.cmd", "utf8")
    const [file, argv, options] = cli.execFile.mock.calls[0]
    expect(file).toBe(runtime)
    expect(argv).toEqual([entry.replace("%%", "%"), "workflows", "validate", "--name", "test-42", "--json"])
    expect(options.shell).toBe(false)
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe("1")
    expect(cli.end).toHaveBeenCalledWith("")
  })

  it("rejects a foreign Windows script before spawning a process", async () => {
    cli.platform.mockReturnValue("win32")
    cli.readFile.mockResolvedValue('node "bb.js" %*')
    await expect(invokeWorkflow({ ...context, dataDir: "D:\\bb" }, "run", "task")).rejects.toThrow("BB CLI")
    expect(cli.execFile).not.toHaveBeenCalled()
  })

  it("verifies the native status response belongs to the selected thread", async () => {
    cli.platform.mockReturnValue("linux")
    reply(status)
    expect(await invokeWorkflow(context, "status", status.id)).toEqual(status)
    expect(cli.execFile.mock.calls[0][1]).toEqual(["workflows", "status", status.id, "--json"])
    for (const field of ["originThreadId", "environmentId", "projectId", "id"]) {
      reply({ ...status, [field]: "other" })
      await expect(invokeWorkflow(context, "status", status.id)).rejects.toThrow("does not belong")
    }
  })

  it("rejects unsupported names, malformed IDs and nonlocal contexts before invoking BB", async () => {
    for (const id of ["../review", "run\n", "--file", "a & b", "a--b", "A", "a".repeat(65)]) {
      await expect(invokeWorkflow(context, "run", id)).rejects.toThrow("Invalid workflow")
    }
    await expect(invokeWorkflow(context, "status", "review")).rejects.toThrow("Invalid workflow")
    await expect(invokeWorkflow({ ...context, threadId: "" }, "run", "review")).rejects.toThrow("project thread")
    await expect(invokeWorkflow({ ...context, serverUrl: "https://example.com" }, "run", "review")).rejects.toThrow("local BB")
    expect(cli.execFile).not.toHaveBeenCalled()
  })

  it("limits the actual UTF-8 argument bytes", async () => {
    await expect(invokeWorkflow(context, "run", "review", { value: "я".repeat(8192) })).rejects.toThrow("16 KiB")
    expect(cli.execFile).not.toHaveBeenCalled()
    await invokeWorkflow(context, "run", "review", { x: "a".repeat(16_384 - 8) })
    expect(Buffer.byteLength(cli.end.mock.calls[0][0])).toBe(16_384)
  })

  it("surfaces BB errors and refuses unconfirmed launches without retrying", async () => {
    reply({ ok: false, error: { message: "Invalid source.", hint: "Check input." } }, { code: 1 })
    await expect(invokeWorkflow(context, "validate", "task")).rejects.toThrow("Invalid source. Check input.")
    reply("bad output", { code: 1 }, "Enable Workflows")
    await expect(invokeWorkflow(context, "run", "task")).rejects.toThrow("Enable Workflows")
    reply({ status: "queued" })
    await expect(invokeWorkflow(context, "run", "task")).rejects.toThrow("No run ID")
    reply("", { killed: true })
    await expect(invokeWorkflow(context, "run", "task")).rejects.toThrow("Check the thread")
    expect(cli.execFile).toHaveBeenCalledTimes(4)
  })
})
