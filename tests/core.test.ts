import { describe, expect, it } from "vitest"
import { inspectWorkflow, isWorkflowName, MAX_WORKFLOW_BYTES, planWorkflow } from "../src/core"

function source(name = "organize", body = "return args", extra = "") {
  return `export const meta = {name:'${name}', description:'Group labels', ${extra}};\n${body}`
}

function catalog(bodies: Record<string, string>) {
  return new Map(Object.entries(bodies).map(([name, body]) => [name, inspectWorkflow(name, source(name, body))]))
}

describe("inspectWorkflow", () => {
  it("extracts phases and sample values from literals without evaluating the body", () => {
    const result = inspectWorkflow("organize", source("organize", 'throw new Error("never run")', `
      phases: [{title: "Read", detail: "Read values"}, {title: "Group"}],
      inputSchema: {
        type: "object",
        properties: {
          topic: {type: "string"},
          mode: {enum: ["fast", "slow"]},
          size: {type: "integer", minimum: 2},
          delta: {type: "number", maximum: -1},
          visible: {type: "boolean", default: false},
          config: {type: "object", properties: {kind: {const: "batch"}}},
          labels: {type: "array", minItems: 1, items: {type: "string", examples: ["blue"]}}
        },
        required: ["topic"]
      }
    `))
    expect(result.description).toEqual("Group labels")
    expect(result.phases).toEqual([{ title: "Read", detail: "Read values" }, { title: "Group" }])
    expect(result.sample).toEqual({
      topic: "", mode: "fast", size: 2, delta: -1, visible: false, config: { kind: "batch" }, labels: ["blue"],
    })
  })

  it("counts source bytes, including multi-byte characters", () => {
    const base = source() + " //"
    const atLimit = base.padEnd(MAX_WORKFLOW_BYTES, "a")
    expect(inspectWorkflow("organize", atLimit).sample).toEqual({})
    expect(() => inspectWorkflow("organize", atLimit.slice(0, -1) + "è")).toThrow("512 KiB")
    expect(() => inspectWorkflow("organize", base + "\u202e")).toThrow("hidden control")
  })

  it.each(["../hidden", "X", "double--dash", "a-", "a_1", "9", "a.js", "a\n", "a".repeat(65), "con", "com1", "nul"])(
    "rejects invalid names %j",
    name => expect(isWorkflowName(name)).toBe(false),
  )

  it("accepts a 64-character name", () => {
    expect(isWorkflowName("a-2" + "b".repeat(61))).toBe(true)
  })

  it.each([
    ["return 1", "export const meta"],
    [source("different"), "filename"],
    [source("organize", "  // empty"), "empty"],
    [source("organize", "import('other')"), "Imports"],
    [source("organize", "export default 1"), "Only the meta"],
    [source("organize", "return 1", 'description: "Other"'), "Duplicate"],
    [source("organize", "return 1", "inputSchema: {__proto__: {bad: true}}"), "forbidden"],
    [source("organize", "return 1", "outputSchema: {constructor: 1}"), "forbidden"],
    [source("organize", "return 1", "phases: [{title:'A'}, {title:'A'}]"), "unique"],
    [source("organize", "return 1", "phases: [{title:'Read', detail:''}]"), "detail"],
    [source("organize", "return 1", "phases: makePhases()"), "literal"],
    [source("organize", "return 1", "get phases() {return []}"), "literal"],
    [source("organize", "return 1", "...external"), "literal"],
    [source("organize", "return 1", "inputSchema: {properties: {level: 4}}"), "schema"],
    [source("organize", "return 1", "inputSchema: {type:'maybe'}"), "type"],
    [source("organize", "return 1", "hidden: true"), "Unknown meta field"],
  ])("rejects malformed or nonliteral metadata and source %#", (text, message) => {
    expect(() => inspectWorkflow("organize", text)).toThrow(message)
  })
})

describe("dependency resolution", () => {
  it("finds direct and nested call sites in source order without scanning comments, strings, or member calls", () => {
    const entries = catalog({
      organize: [
        '// await workflow("comment")',
        'const text = "workflow(\\\"literal\\\")"',
        'object.workflow("property")',
        'await workflow("fetch", args)',
        'const f = () => workflow({name: "group"}, {label: args.label})',
        'await workflow({scriptPath: ".bb/workflows/format.js"})',
        'return await workflow("fetch")',
      ].join("\n"),
      fetch: "return []",
      group: "return []",
      format: "return []",
    })
    expect(entries.get("organize")?.dependencies).toEqual(["fetch", "group", "format"])
    expect(planWorkflow("organize", entries)).toEqual(["fetch", "group", "format", "organize"])
  })

  it.each([
    "workflow(args.name)", "workflow({name: args.x})", "workflow()", "workflow('../elsewhere')",
    "workflow({scriptPath:'/absolute/path.js'})", "workflow({scriptPath:'.bb/workflows/../unsafe.js'})",
    "workflow({name:'one',scriptPath:'.bb/workflows/two.js'})", "workflow({scriptPath:'.bb/workflows/a--b.js'})",
    "const child = workflow; child('other')", "workflow.call(null, 'other')",
  ])("rejects dynamic or unsafe child references %s", call => {
    expect(() => inspectWorkflow("organize", source("organize", call))).toThrow()
  })

  it("does not install separate files for inline children", () => {
    const body = `return await workflow({script:${JSON.stringify(source("inner"))}})`
    expect(planWorkflow("solo", catalog({ solo: body }))).toEqual(["solo"])
    const entries = catalog({ parent: 'return workflow("solo")', solo: body })
    expect(() => planWorkflow("parent", entries)).toThrow("one level")
  })

  it("explains missing dependencies, cycles and unsupported nesting", () => {
    const a = 'return workflow("b")'
    expect(() => planWorkflow("a", catalog({ a }))).toThrow("a → b")
    expect(() => planWorkflow("a", catalog({ a, b: 'return workflow("a")' }))).toThrow("cycle")
    expect(() => planWorkflow("a", catalog({ a, b: 'return workflow("c")', c: "return 1" }))).toThrow("one level")
  })
})
