import { createHash } from "node:crypto"
import type { Detail, Entry, FileState, WorkflowFile } from "../contract"
import { inspectWorkflow, isWorkflowName, planWorkflow, type InspectedWorkflow } from "./index"

export interface Pair {
  name: string
  source: string | null
  existing: string | null
  base?: string
  error?: string
}

type Inspection = { sha: string | null; definition?: InspectedWorkflow; error?: string }
type Snapshot = { file: WorkflowFile; hash: string; library: Inspection; project: Inspection }
type Route = { names: string[]; error?: string }
type Side = "library" | "project"

const digest = (text: string) => createHash("sha256").update(text).digest("hex")
const reason = (error: unknown) => error instanceof Error ? error.message : "Workflow inspection failed."

function inspect(name: string, source: string | null, error?: string): Inspection {
  const sha = source === null ? null : digest(source)
  if (error || source === null) return { sha, error }
  try {
    return { sha, definition: inspectWorkflow(name, source) }
  } catch (e) {
    return { sha, error: reason(e) }
  }
}

function classify(library: Inspection, project: Inspection, base?: string): FileState {
  if (!library.definition && !project.definition) return "invalid"
  if (library.error || project.error) return "conflict"
  if (!library.definition) return "local"
  if (!project.definition) return "missing"
  if (library.sha === project.sha) return "ready"
  if (base === library.sha) return "changed"
  if (base === project.sha) return "update"
  return "conflict"
}

function snapshot({ name, source, existing, base, error }: Pair): Snapshot {
  if (!isWorkflowName(name)) error = "Use lowercase kebab-case names without reserved device names."
  const library = inspect(name, source, error)
  const project = source === existing ? library : inspect(name, existing, error)
  const state = classify(library, project, base)
  const hash = digest(JSON.stringify([name, state, library.sha, project.sha, library.error, project.error]))
  return { file: { name, state, source, existing }, hash, library, project }
}

function aggregate(files: WorkflowFile[], pull: Route, push: Route): FileState {
  if (pull.error && push.error) return "invalid"
  const states = new Set(files.map(file => file.state))
  if (states.has("invalid") || states.has("conflict")) return "conflict"
  const incoming = states.has("update") || states.has("missing")
  const outgoing = states.has("changed") || states.has("local")
  if (incoming && outgoing) return "conflict"
  if (incoming) return pull.error ? "conflict" : states.has("update") ? "update" : "missing"
  if (outgoing) return push.error ? "conflict" : states.has("changed") ? "changed" : "local"
  return !pull.error && !push.error && JSON.stringify(pull.names) === JSON.stringify(push.names) ? "ready" : "conflict"
}

export class SyncPlan {
  private readonly snapshots = new Map<string, Snapshot>()
  private readonly library = new Map<string, InspectedWorkflow>()
  private readonly project = new Map<string, InspectedWorkflow>()

  constructor(pairs: Pair[], private readonly identity: string) {
    for (const pair of pairs) {
      if (this.snapshots.has(pair.name)) throw new Error("Duplicate workflow filename: " + pair.name)
      const item = snapshot(pair)
      this.snapshots.set(pair.name, item)
      if (item.library.definition) this.library.set(pair.name, item.library.definition)
      if (item.project.definition) this.project.set(pair.name, item.project.definition)
    }
  }

  private route(name: string, side: Side): Route {
    const root = this.snapshots.get(name)![side]
    if (!root.definition) return { names: [], error: root.error ?? `${name}.js is missing from the ${side}.` }
    for (const key of root.definition.dependencies) {
      const child = this.snapshots.get(key)
      if (child?.[side].definition) continue
      const issue = child?.[side].error
      const action = side === "project" && child?.library.definition
        ? `Install ${key}.js in the project first.`
        : side === "library" && child?.project.definition
          ? `Import ${key}.js into the library first.`
          : `Add ${key}.js to the ${side}.`
      return { names: [], error: `Dependency ${key}.js in ${side}. ${issue ?? action}` }
    }
    try {
      return { names: planWorkflow(name, this[side]) }
    } catch (e) {
      return { names: [], error: reason(e) }
    }
  }

  private describe(name: string) {
    const root = this.snapshots.get(name)
    if (!root) throw new Error("Workflow not found.")
    const pull = this.route(name, "library")
    const push = this.route(name, "project")
    const library = root.library.definition
    const project = root.project.definition
    const dependencies = [...new Set([...(library?.dependencies ?? []), ...(project?.dependencies ?? [])])]
    const keys = new Set([...pull.names, ...push.names])
    keys.delete(name)
    keys.add(name)
    const files = [...keys].map(key => this.snapshots.get(key)!.file)
    const state = aggregate(files, pull, push)
    const definition = !pull.error ? library : project ?? library
    const variants = [name, ...dependencies].map(key => this.snapshots.get(key)?.hash ?? null)
    const revision = digest(JSON.stringify([this.identity, name, variants, pull, push]))
    const entry: Entry = {
      name, description: definition?.description ?? "", dependencies, state, version: revision.slice(0, 16),
    }
    if (state === "invalid") {
      const errors = [pull.error, push.error].filter(Boolean)
      entry.error = [...new Set(errors)].join(" ")
    }
    return { entry, definition, files, revision, pull, push }
  }

  entries(): Entry[] {
    return [...this.snapshots.keys()].sort().map(name => this.describe(name).entry)
  }

  detail(name: string): Detail {
    const { entry, definition, files, revision, pull, push } = this.describe(name)
    if (entry.state === "invalid" || !definition) throw new Error(entry.error)
    return {
      ...entry, files: files.map(file => ({ ...file })), revision,
      sample: definition.sample, inputSchema: definition.inputSchema,
      pull: pull.names, push: push.names,
      ...(pull.error && { pullError: pull.error }), ...(push.error && { pushError: push.error }),
    }
  }
}
