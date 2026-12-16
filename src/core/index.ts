import { parse, type AnyNode } from "acorn"
import { isObject, sampleInput, schema } from "./schema"

export const MAX_WORKFLOW_BYTES = 512 * 1024

export interface InspectedWorkflow {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  sample: Record<string, unknown>
  phases: Array<{ title: string; detail?: string }>
  dependencies: string[]
  hasInlineChild?: boolean
}

export function isWorkflowName(name: string): boolean {
  return typeof name === "string" && name.length <= 64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)
}

function assertName(name: string) {
  if (!isWorkflowName(name)) throw new Error("Use a non-reserved lowercase kebab-case name of at most 64 characters")
}

const hidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u
const forbidden = new Set(["__proto__", "constructor", "prototype"])

function literal(node: AnyNode | null, depth = 0): unknown {
  if (depth > 64) throw new Error("Workflow metadata exceeds the maximum nesting depth")
  if (!node) throw new Error("Expected a literal value")
  if (node.type === "Literal") {
    const { value } = node
    if (value === null || typeof value === "boolean" || typeof value === "string" || Number.isFinite(value)) return value
  }
  if (node.type === "UnaryExpression" && (node.operator === "+" || node.operator === "-") &&
      node.argument.type === "Literal" && typeof node.argument.value === "number" && Number.isFinite(node.argument.value)) {
    return node.operator === "-" ? -node.argument.value : node.argument.value
  }
  if (node.type === "ArrayExpression") {
    return node.elements.map(child => literal(child, depth + 1))
  }
  if (node.type === "ObjectExpression") {
    const result: Record<string, unknown> = {}
    for (const property of node.properties) {
      if (property.type !== "Property" || property.computed || property.kind !== "init" || property.method || property.shorthand) {
        throw new Error("Only plain literal properties are allowed")
      }
      const { key: field } = property
      const key = field.type === "Identifier" ? field.name : field.type === "Literal" ? field.value : undefined
      if (typeof key !== "string" || forbidden.has(key)) throw new Error("Invalid or forbidden property key")
      if (Object.hasOwn(result, key)) throw new Error(`Duplicate key "${key}"`)
      result[key] = literal(property.value, depth + 1)
    }
    return result
  }
  throw new Error("Use literal JSON values in workflow metadata and child references")
}

function readPhases(value: unknown): InspectedWorkflow["phases"] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error("meta.phases must be an array")
  const seen = new Set<string>()
  return value.map((phase, index) => {
    if (!isObject(phase) || Object.keys(phase).some(key => key !== "title" && key !== "detail")) {
      throw new Error(`Invalid meta.phases[${index}]`)
    }
    const { title, detail } = phase
    if (typeof title !== "string" || !title.trim() || seen.has(title)) {
      throw new Error("Each phase must have a unique, non-empty title")
    }
    seen.add(title)
    if (detail === undefined) return { title }
    if (typeof detail !== "string" || !detail.trim()) throw new Error(`Invalid meta.phases[${index}].detail`)
    return { title, detail }
  })
}

function childReference(node?: AnyNode): { name: string } | { script: string } {
  let ref: unknown
  if (!node) throw new Error("Missing child workflow name")
  if (node.type === "TemplateLiteral" && node.quasis.length === 1) {
    ref = node.quasis[0].value.cooked
  } else {
    try {
      ref = literal(node)
    } catch {
      throw new Error("Dynamic workflow references are unsupported. Use a literal child name")
    }
  }
  if (typeof ref === "string") return { name: ref }
  if (isObject(ref) && Object.keys(ref).length === 1) {
    if (typeof ref.name === "string") return { name: ref.name }
    if (typeof ref.script === "string") return { script: ref.script }
    if (typeof ref.scriptPath === "string") {
      const match = /^(?:\.\/)?\.bb\/workflows\/([a-z0-9-]+)\.js$/.exec(ref.scriptPath)
      if (!match) throw new Error("Only .bb/workflows/<name>.js child paths are supported")
      return { name: match[1] }
    }
  }
  throw new Error("Specify a single literal child name, scriptPath or script")
}

function isNode(value: unknown): value is AnyNode {
  return isObject(value) && typeof value.type === "string"
}

function children(body: AnyNode[], inline: boolean) {
  const names = new Set<string>()
  let hasInlineChild = false
  const stack: Array<{node: AnyNode, parent?: AnyNode}> = body.map(node => ({ node })).reverse()
  while (stack.length) {
    const { node, parent } = stack.pop()!
    const { type } = node
    if (type === "ImportDeclaration" || type === "ImportExpression" || type === "MetaProperty") {
      throw new Error("Imports are unavailable in BB workflows")
    }
    if (type.startsWith("Export")) throw new Error("Only the meta export is allowed")
    if (type === "Identifier" && node.name === "workflow") {
      if (parent?.type === "MemberExpression" && !parent.computed && parent.property === node) continue
      if (parent?.type === "Property" && !parent.computed && !parent.shorthand && parent.key === node) continue
      if (parent?.type !== "CallExpression" || parent.callee !== node) {
        throw new Error("Dynamic workflow aliases are unsupported. Call workflow() directly")
      }
      if (inline) throw new Error("BB allows only one level of child workflows")
      const ref = childReference(parent.arguments[0])
      if ("script" in ref) {
        inspect(undefined, ref.script)
        hasInlineChild = true
      } else {
        assertName(ref.name)
        names.add(ref.name)
      }
    }
    for (const field of Object.values(node).reverse()) {
      if (Array.isArray(field)) {
        for (let j = field.length - 1; j >= 0; j--) {
          if (isNode(field[j])) stack.push({node: field[j], parent: node})
        }
      } else if (isNode(field)) stack.push({node: field, parent: node})
    }
  }
  return { dependencies: [...names], hasInlineChild }
}

function inspect(name: string | undefined, source: string): InspectedWorkflow {
  if (source.length > MAX_WORKFLOW_BYTES || new TextEncoder().encode(source).length > MAX_WORKFLOW_BYTES) {
    throw new Error("Workflow source exceeds 512 KiB")
  }
  if (hidden.test(source)) throw new Error("Workflow contains a hidden control character")
  const { body } = parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  })
  const first = body[0]
  const declaration = first?.type === "ExportNamedDeclaration" ? first.declaration : undefined
  const binding = declaration?.type === "VariableDeclaration" && declaration.kind === "const" &&
    declaration.declarations.length === 1 ? declaration.declarations[0] : undefined
  if (binding?.id.type !== "Identifier" || binding.id.name !== "meta" || binding.init?.type !== "ObjectExpression") {
    throw new Error("Start the workflow with export const meta = { ... }")
  }
  const meta = literal(binding.init)
  if (!isObject(meta) || typeof meta.name !== "string") throw new Error("meta.name is required")
  assertName(meta.name)
  if (name !== undefined && meta.name !== name) throw new Error(`meta.name must match the filename ${name}.js`)
  if (typeof meta.description !== "string" || !meta.description.trim()) throw new Error("meta.description is required")
  for (const key of Object.keys(meta)) {
    if (!["name", "description", "phases", "inputSchema", "outputSchema"].includes(key)) {
      throw new Error(`Unknown meta field "${key}"`)
    }
  }
  if (!body.slice(1).some(statement => statement.type !== "EmptyStatement")) throw new Error("Workflow body is empty")
  const inputSchema = schema(meta.inputSchema, "meta.inputSchema")
  schema(meta.outputSchema, "meta.outputSchema")
  return {
    name: meta.name,
    description: meta.description,
    phases: readPhases(meta.phases),
    inputSchema,
    sample: sampleInput(inputSchema),
    ...children(body.slice(1), name === undefined),
  }
}

export function inspectWorkflow(name: string, source: string): InspectedWorkflow {
  assertName(name)
  return inspect(name, source)
}

export function planWorkflow(name: string, catalog: ReadonlyMap<string, InspectedWorkflow>): string[] {
  assertName(name)
  const ordered = new Set<string>()
  function visit(key: string, parents: string[]) {
    assertName(key)
    const path = [...parents, key].join(" → ")
    if (parents.includes(key)) throw new Error(`Workflow dependency cycle: ${path}`)
    if (parents.length > 1) throw new Error(`BB allows only one level of child workflows: ${path}`)
    const item = catalog.get(key)
    if (!item) throw new Error(`Workflow missing or invalid: ${path}`)
    if (item.name !== key) throw new Error(`Workflow name mismatch for ${key}`)
    if (parents.length && item.hasInlineChild) throw new Error(`BB allows only one level of child workflows: ${path}`)
    for (const child of item.dependencies) visit(child, [...parents, key])
    ordered.add(key)
  }
  visit(name, [])
  return [...ordered]
}
