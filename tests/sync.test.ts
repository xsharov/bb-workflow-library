import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { SyncPlan, type Pair } from "../src/core/sync"

const sha = (source: string) => createHash("sha256").update(source).digest("hex")

function source(name: string, dependencies: string[] = []) {
  return [
    `export const meta = {name:"${name}",description:"Inspect ${name}",inputSchema:{type:"boolean"}}`,
    ...dependencies.map(child => `await workflow("${child}", args)`),
    "return args",
  ].join("\n")
}

function same(name: string, children: string[] = []): Pair {
  const text = source(name, children)
  return { name, source: text, existing: text }
}

const text = source("inspect")
const other = text + "\n"
const base = sha(text)
const first = source("inspect", ["first"])
const second = source("inspect", ["second"])
const pair: Pair = { name: "inspect", source: text, existing: text }
const parent = same("parent", ["inspect"])
const plan = (...pairs: Pair[]) => new SyncPlan(pairs, "test environment")

describe("per-file provenance", () => {
  it.each([
    ["ready", text, text, undefined],
    ["ready", other, other, base],
    ["missing", text, null, undefined],
    ["local", null, text, undefined],
    ["changed", text, other, base],
    ["update", other, text, base],
    ["conflict", text, other, undefined],
    ["conflict", text, other, sha("different history")],
    ["conflict", text, "", sha("")],
    ["conflict", "not valid source", text, base],
    ["invalid", null, null, undefined],
    ["invalid", "", "", undefined],
  ] as const)("classifies %s", (expected, source, existing, base) => {
    const engine = plan({ name: "inspect", source, existing, base })
    const [entry] = engine.entries()
    expect(entry.state).toBe(expected)
    if (expected === "invalid") {
      expect(entry.error).toBeTruthy()
      expect(() => engine.detail("inspect")).toThrow(entry.error)
    } else {
      const detail = engine.detail("inspect")
      expect(detail.state).toBe(expected)
      expect(detail.files).toEqual([{ name: "inspect", state: expected, source, existing }])
      expect(detail.version).toBe(entry.version)
      expect(detail.revision).toMatch(/^[0-9a-f]{64}$/)
      expect(detail.sample).toBe(false)
    }
  })

  it("reports bad filenames even when a file read failed and rejects duplicated inputs", () => {
    expect(() => plan(pair, pair)).toThrow("Duplicate")
    for (const name of ["aux", "../outside", "Upper", "bad_filename"]) {
      const engine = plan({ ...pair, name, error: "Read failed" })
      expect(engine.entries()[0]).toMatchObject({ state: "invalid", error: expect.stringContaining("kebab-case") })
      expect(() => engine.detail(name)).toThrow("kebab-case")
    }
    expect(() => plan(pair).detail("unknown")).toThrow("not found")
  })

  it("offers only explicit repair for a malformed but readable project workflow", () => {
    const detail = plan({ ...pair, existing: "return 1" }).detail("inspect")
    expect(detail).toMatchObject({ state: "conflict", pull: ["inspect"], push: [], pushError: expect.stringContaining("meta") })
  })

  it("never treats a failed read as a missing target", () => {
    const engine = plan({ ...pair, existing: null, error: "Unable to read target" }, parent)
    expect(engine.entries().map(e => e.state)).toEqual(["invalid", "invalid"])
    expect(() => engine.detail("parent")).toThrow(/inspect.*Unable to read target/)
  })
})

describe("bidirectional dependency plans", () => {
  it.each([
    ["ready", text, text, ["inspect", "parent"], ["inspect", "parent"]],
    ["missing", text, null, ["inspect", "parent"], []],
    ["local", null, text, [], ["inspect", "parent"]],
    ["changed", text, other, ["inspect", "parent"], ["inspect", "parent"]],
    ["update", other, text, ["inspect", "parent"], ["inspect", "parent"]],
    ["conflict", text + " ", other, ["inspect", "parent"], ["inspect", "parent"]],
  ] as const)("propagates %s to the parent without changing its own file state", (state, source, existing, pull, push) => {
    const detail = plan(parent, { ...pair, source, existing, base }).detail("parent")
    expect(detail).toMatchObject({ state, pull, push, dependencies: ["inspect"] })
    expect(detail.files.map(file => [file.name, file.state])).toEqual([["inspect", state], ["parent", "ready"]])
  })

  it("installs an entirely new library collection and imports an entirely local one", () => {
    const all = [same("b"), same("a"), same("collection", ["b", "a", "b"])]
    const pull = plan(...all.map(file => ({ ...file, existing: null }))).detail("collection")
    expect(pull).toMatchObject({ state: "missing", pull: ["b", "a", "collection"], push: [] })
    const push = plan(...all.map(file => ({ ...file, source: null }))).detail("collection")
    expect(push).toMatchObject({ state: "local", push: ["b", "a", "collection"], pull: [] })
  })

  it("keeps distinct dependency sets and exposes both for review with the root last", () => {
    const detail = plan({ ...pair, source: first, existing: second }, same("first"), same("second")).detail("inspect")
    expect(detail.state).toBe("conflict")
    expect(detail.pull).toEqual(["first", "inspect"])
    expect(detail.push).toEqual(["second", "inspect"])
    expect(detail.dependencies).toEqual(["first", "second"])
    expect(detail.files.map(f => f.name)).toEqual(["first", "second", "inspect"])
  })

  it("refuses automatic resolution when the child and parent changed on different sides", () => {
    const root = { ...parent, source: parent.source + " ", base: sha(parent.source!) }
    const detail = plan(root, { ...pair, existing: other, base }).detail("parent")
    expect(detail.state).toBe("conflict")
    expect(detail.files.map(f => f.state)).toEqual(["changed", "update"])
  })

  it("treats new local and library-only dependencies as mixed changes", () => {
    const detail = plan(
      { ...pair, source: first, existing: second, base: sha(first) },
      { ...same("first"), existing: null },
      { ...same("second"), source: null },
    ).detail("inspect")
    expect(detail.state).toBe("conflict")
    expect(detail.files.map(f => f.state)).toEqual(["missing", "local", "changed"])
  })

  it("identifies mismatched children even for a new library parent", () => {
    const preview = plan({ ...parent, existing: null }, { ...pair, existing: other }).detail("parent")
    expect(preview).toMatchObject({ state: "conflict", pull: ["inspect", "parent"], push: [] })
  })

  it("advises installing a library child before importing a local parent", () => {
    const engine = plan({ ...parent, source: null }, { ...pair, existing: null })
    expect(() => engine.detail("parent")).toThrow("Install inspect.js in the project first")
  })

  it("enumerates the invalid dependency and preserves unrelated catalog entries", () => {
    const engine = plan(parent, { ...pair, source: "return 1", existing: null }, same("working"))
    expect(() => engine.detail("parent")).toThrow(/inspect.*meta/)
    expect(engine.detail("working").state).toBe("ready")
  })

  it("blocks invalid directions or dependency cycles without hiding a valid repair", () => {
    const loop = source("inspect", ["inspect"])
    const preview = plan({ ...pair, source: loop }).detail("inspect")
    expect(preview).toMatchObject({ state: "conflict", pull: [], push: ["inspect"], pullError: expect.stringContaining("cycle") })
    expect(() => plan(parent, { ...pair, source: first, existing: first }, same("first")).detail("parent"))
      .toThrow("one level")
  })
})

describe("revision-bound previews", () => {
  const root = { ...pair, source: first, existing: second }
  const a = same("first")
  const b = same("second")
  const initial = plan(root, a, b).detail("inspect")

  it("is stable across directory order, irrelevant edits and repeated scans", () => {
    expect(plan(b, same("unrelated"), root, a).detail("inspect")).toEqual(initial)
    const engine = plan(root, a, b)
    const view = engine.detail("inspect")
    view.files[0].name = "changed-by-viewer"
    expect(engine.detail("inspect")).toEqual(initial)
  })

  it("invalidates polling versions and approvals when either copy or any dependency changes", () => {
    for (const mutation of [
      plan({ ...root, source: first + " " }, a, b),
      plan({ ...root, existing: second + " " }, a, b),
      plan(root, { ...a, source: a.source + "\n" }, b),
      plan(root, a, { ...b, existing: b.existing + "\n" }),
      plan({ ...root, base: sha(first) }, a, b),
      new SyncPlan([root, a, b], "another thread"),
    ]) {
      const next = mutation.detail("inspect")
      expect(next.version).not.toBe(initial.version)
      expect(next.revision).not.toBe(initial.revision)
    }
  })
})
