import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { platform } from "node:os"
import { posix, win32 } from "node:path"

export type WorkflowContext = {
  dataDir: string
  serverUrl: string
  projectId: string
  environmentId: string
  threadId: string
}

type JsonObject = Record<string, unknown>
type Action = "validate" | "run" | "status"

const workflowName = /^(?=.{1,64}$)[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const runId = /^wfr_[A-Za-z0-9_-]{1,128}$/
const launcherHelp = "BB CLI is unavailable. Restart BB and install its CLI in Settings → General → Command line."

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function cliEnvironment(context: WorkflowContext): NodeJS.ProcessEnv {
  const url = new URL(context.serverUrl)
  if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("A local BB server URL is required.")
  }
  for (const id of [context.projectId, context.threadId, context.environmentId]) {
    if (typeof id !== "string" || !/^[\w-]{1,256}$/.test(id)) throw new Error("Select a BB project thread with an execution environment.")
  }
  const env: NodeJS.ProcessEnv = {}
  for (const key of ["HOME", "PATH", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  return {
    ...env,
    BB_DATA_DIR: context.dataDir,
    BB_SERVER_URL: url.origin,
    BB_PROJECT_ID: context.projectId,
    BB_ENVIRONMENT_ID: context.environmentId,
    BB_THREAD_ID: context.threadId,
  }
}

async function launcher(dataDir: string, env: NodeJS.ProcessEnv) {
  const windows = platform() === "win32"
  const path = windows ? win32 : posix
  if (!path.isAbsolute(dataDir)) throw new Error(launcherHelp)
  const file = path.join(dataDir, "bin", windows ? "bb.cmd" : "bb")
  if (!windows) return { file, prefix: [] }

  const text = await readFile(file, "utf8").catch(() => "")
  const match = /^:run\r?\n"([^"\r\n]+)" "([^"\r\n]+)" %\*\r?$/im.exec(text)
  if (!match) throw new Error(launcherHelp)
  const runtime = match[1].replaceAll("%%", "%")
  const entry = match[2].replaceAll("%%", "%")
  if (!win32.isAbsolute(runtime) || !/\.exe$/i.test(runtime)
    || !win32.isAbsolute(entry) || !/[\\/]dist[\\/]bb\.js$/i.test(entry)) throw new Error(launcherHelp)
  if (/^set "ELECTRON_RUN_AS_NODE=1"\r?$/im.test(text)) env.ELECTRON_RUN_AS_NODE = "1"
  return { file: runtime, prefix: [entry] }
}

function failureMessage(output: unknown, stderr: string): string {
  if (isObject(output) && isObject(output.error) && typeof output.error.message === "string") {
    const hint = typeof output.error.hint === "string" ? output.error.hint : ""
    return [output.error.message, hint].filter(Boolean).join(" ").slice(0, 2048)
  }
  return stderr.trim().slice(0, 1024) || "Invalid response from BB Workflows. Check that the Workflows plugin is enabled."
}

export async function invokeWorkflow(
  context: WorkflowContext,
  action: Action,
  nameOrId: string,
  args: JsonObject = {},
): Promise<JsonObject> {
  if (action !== "run" && action !== "validate" && action !== "status") throw new Error("Unknown workflow action.")
  if (typeof nameOrId !== "string" || !(action === "status" ? runId : workflowName).test(nameOrId)) throw new Error("Invalid workflow name or run ID.")
  if (!isObject(args)) throw new Error("Workflow arguments must be a JSON object.")
  const input = action === "run" ? JSON.stringify(args) : ""
  if (Buffer.byteLength(input, "utf8") > 16 * 1024) throw new Error("Workflow arguments exceed the BB CLI limit of 16 KiB.")
  const env = cliEnvironment(context)
  const { file, prefix } = await launcher(context.dataDir, env)
  const argv = [...prefix, "workflows", action]
  if (action !== "status") argv.push("--name")
  argv.push(nameOrId)
  if (action === "run") argv.push("--args-stdin")
  argv.push("--json")

  const result = await new Promise<JsonObject>((resolve, reject) => {
    const child = execFile(file, argv, {
      env, cwd: context.dataDir, shell: false, windowsHide: true, encoding: "utf8",
      timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error?.code === "ENOENT" || error?.code === "EACCES") return reject(new Error(launcherHelp))
      if (error?.killed || error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        return reject(new Error(action === "run"
          ? "BB did not confirm the launch. Check the thread before starting another run."
          : "BB Workflows exceeded the time or output limit."))
      }
      let output: unknown
      try { output = JSON.parse(stdout) } catch { return reject(new Error(failureMessage(null, stderr))) }
      if (error || !isObject(output) || output.ok === false) return reject(new Error(failureMessage(output, stderr)))
      resolve(output)
    })
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(new Error("Could not send workflow arguments to BB."))
    })
    child.stdin?.end(input)
  })

  if (action === "run" && (typeof result.runId !== "string" || !runId.test(result.runId))) {
    throw new Error("No run ID returned. Check the thread before starting another run.")
  }
  if (action === "status" && (result.id !== nameOrId || result.projectId !== context.projectId
    || result.originThreadId !== context.threadId || result.environmentId !== context.environmentId)) {
    throw new Error("Workflow run does not belong to this thread and environment.")
  }
  return result
}
