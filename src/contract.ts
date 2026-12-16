import { defineRpcContract } from "@get-bb/plugin-sdk"
import { z } from "zod"

const thread = z.object({ threadId: z.string().min(1).max(200) }).strict()
const id = z.string().max(64).regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
const target = thread.extend({ name: id })
const data = z.record(z.string(), z.unknown())
const state = z.enum(["ready", "missing", "changed", "update", "local", "conflict", "invalid"])
const entry = z.object({
  name: z.string(), description: z.string(),
  state, version: z.string().optional(),
  dependencies: z.array(z.string()), error: z.string().optional()
})
const file = z.object({
  name: z.string(), source: z.string().nullable(), existing: z.string().nullable(), state
})
const detail = entry.extend({
  files: z.array(file), revision: z.string(), sample: z.unknown(), inputSchema: data,
  pull: z.array(z.string()), push: z.array(z.string()),
  pullError: z.string().optional(), pushError: z.string().optional()
})
const checked = target.extend({ revision: z.string().length(64) })
const result = z.object({ message: z.string(), runId: z.string().optional(), data })
const catalog = z.object({ root: z.string(), workspace: z.string(), items: z.array(entry) })

export type Catalog = z.infer<typeof catalog>
export type Detail = z.infer<typeof detail>
export type Entry = z.infer<typeof entry>
export type FileState = z.infer<typeof state>
export type WorkflowFile = z.infer<typeof file>
export type ActionResult = z.infer<typeof result>

export const rpcContract = defineRpcContract({
  catalog: { input: thread, output: catalog },
  detail: { input: target, output: detail },
  save: { input: target.extend({ source: z.string().min(1).max(524288) }), output: result },
  import: { input: checked, output: result },
  publish: { input: checked.extend({ overwrite: z.boolean() }), output: result },
  update: { input: checked.extend({ overwrite: z.boolean() }), output: result },
  install: { input: checked.extend({ overwrite: z.boolean() }), output: result },
  validate: { input: checked, output: result },
  run: { input: checked.extend({ args: z.json() }), output: result },
  status: { input: thread.extend({ runId: z.string().min(1).max(160) }), output: result }
})
