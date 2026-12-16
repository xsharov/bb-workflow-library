// @vitest-environment jsdom
import { act, fireEvent, cleanup, waitFor } from "@testing-library/react"
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app"
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app"
import type { ComponentType } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { rpcContract, type Detail } from "../src/contract"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const threadId = "current"
const revision = "a".repeat(64)
const name = "draft"

function workflow(state: Detail["state"], version = revision, id = name): Detail {
  return {
    name: id, state, description: "Draft an outline", dependencies: ["read"], revision: version, version,
    pull: state === "local" ? [] : ["read", id],
    push: state === "missing" ? [] : ["read", id],
    inputSchema: { type: "object" }, sample: { topic: "start" },
    files: ["read", id].map(file => ({
      name: file, state, source: state === "local" ? null : "return 1",
      existing: state === "ready" ? "return 1" : state === "missing" ? null : "return 2",
    })),
  }
}

function fake(state: Detail["state"] = "ready"): PluginRpcTestHandlers<typeof rpcContract> {
  let id = name
  const sync = () => {
    state = "ready"
    return { message: "Files installed", data: {} }
  }
  return {
    catalog: () => ({ root: "/library", workspace: "/project", items: [workflow(state, revision, id)] }),
    detail: () => workflow(state, revision, id),
    save: input => {
      id = input.name
      state = "missing"
      return { message: "Saved", data: {} }
    },
    install: sync,
    import: sync,
    publish: sync,
    update: sync,
    validate: () => ({ message: "Valid", data: {} }),
    run: () => ({ message: "Started", runId: "wfr_42", data: {} }),
    status: () => ({ message: "Complete", data: {} }),
  }
}

async function tab(rpc: PluginRpcTestHandlers<typeof rpcContract>) {
  const app = await loadPluginApp(() => import("../src/app"))
  const registration = app.tabs[0]!
  expect(registration.context.kind).toBe("thread")
  expect(registration.availability).toBe("fixed")
  const component = registration.component as ComponentType<{threadId: string; environment: null}>
  return renderSlot({ component }, { threadId, environment: null }, { rpc, experimental_rpcContract: rpcContract })
}

describe("Workflow Library", () => {
  it("uses the current thread and filters workflows on the navigation page", async () => {
    const app = await loadPluginApp(() => import("../src/app"))
    const threads = ["first", threadId].map(id => ({
      id, title: id, projectId: "project", environment: { name: "workspace" },
    } as PluginSidebarThread))
    const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, {
      rpc: fake(), context: { projectId: "project", threadId }, sidebarThreads: { threads, status: "ready" },
    })
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls[0]).toEqual({ method: "catalog", input: { threadId } })
    fireEvent.change(slot.getByRole("searchbox"), { target: { value: "absent" } })
    await slot.findByText("No matches")
    fireEvent.change(slot.getByRole("searchbox"), { target: { value: "outline" } })
    await slot.findByText("Run")
    fireEvent.change(slot.getByRole("combobox"), { target: { value: "first" } })
    await waitFor(() => expect(slot.inspection.rpcCalls).toContainEqual({ method: "catalog", input: { threadId: "first" } }))
  })

  it("previews dependencies and requires consent before overwriting changed files", async () => {
    const slot = await tab(fake("changed"))
    const update = await slot.findByRole("button", { name: "Update project" })
    expect(update.hasAttribute("disabled")).toBe(true)
    expect(slot.queryByText("Run")).toBeNull()
    fireEvent.click(slot.getByText("read.js"))
    fireEvent.click(slot.getByText("Project"))
    await slot.findByText("return 2")
    expect(slot.inspection.rpcCalls.map(call => call.method)).toEqual(["catalog", "detail"])
    fireEvent.click(slot.getByRole("checkbox"))
    fireEvent.click(update)
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "update", input: { threadId, name, revision, overwrite: true } })
  })

  it("saves a new library file without writing to the project or starting a run", async () => {
    const slot = await tab(fake())
    await slot.findByText("Run")
    fireEvent.click(slot.getByRole("button", { name: "New workflow" }))
    const title = slot.getByLabelText("Workflow name")
    const editor = slot.getByLabelText("JavaScript source") as HTMLTextAreaElement
    const save = slot.getByRole("button", { name: "Save to library" })
    fireEvent.change(title, { target: { value: name } })
    expect(save.hasAttribute("disabled")).toBe(true)
    fireEvent.change(title, { target: { value: "word-count" } })
    expect(editor.value).toContain('name: "word-count"')
    const source = editor.value + "\n"
    fireEvent.change(editor, { target: { value: source } })
    fireEvent.focus(window)
    await waitFor(() => expect(slot.inspection.rpcCalls.filter(c => c.method === "catalog")).toHaveLength(2))
    expect(editor.value).toBe(source)
    fireEvent.click(save)
    await slot.findByText("Install in project")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "save", input: { threadId, name: "word-count", source } })
    expect(slot.inspection.rpcCalls.some(c => c.method === "install" || c.method === "run")).toBe(false)
  })

  it("previews and imports project-only source", async () => {
    const slot = await tab(fake("local"))
    fireEvent.click(await slot.findByText("draft.js"))
    await slot.findByText("return 2")
    fireEvent.click(slot.getByText("Import into library"))
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "import", input: { threadId, name, revision } })
  })

  it.each([
    ["changed", "Publish to library", "publish"],
    ["update", "Update project", "update"],
  ] as const)("offers a safe direction for %s", async (state, label, method) => {
    const slot = await tab(fake(state))
    fireEvent.click(await slot.findByText(label))
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls).toContainEqual({ method, input: { threadId, name, revision, overwrite: false } })
  })

  it("requires separate consent for each direction when the two versions conflict", async () => {
    const slot = await tab(fake("conflict"))
    const publish = await slot.findByRole("button", { name: "Publish to library" })
    const update = slot.getByRole("button", { name: "Update project" })
    expect(publish.hasAttribute("disabled")).toBe(true)
    expect(update.hasAttribute("disabled")).toBe(true)
    fireEvent.click(slot.getByRole("checkbox", { name: /Replace the project/ }))
    expect(publish.hasAttribute("disabled")).toBe(true)
    expect(update.hasAttribute("disabled")).toBe(false)
    fireEvent.click(slot.getByRole("checkbox", { name: /Replace the library/ }))
    expect(update.hasAttribute("disabled")).toBe(true)
    fireEvent.click(publish)
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "publish", input: { threadId, name, revision, overwrite: true } })
  })

  it("discards replacement consent when a dependency changes during polling", async () => {
    const timers = vi.spyOn(window, "setInterval")
    let detail = workflow("conflict")
    const slot = await tab({ ...fake(),
      catalog: () => ({ root: "/library", workspace: "/project", items: [detail] }),
      detail: () => detail,
    })
    const button = await slot.findByRole("button", { name: "Publish to library" })
    fireEvent.click(slot.getByRole("checkbox", { name: /Replace the library/ }))
    expect(button.hasAttribute("disabled")).toBe(false)
    detail = workflow("conflict", "b".repeat(64))
    detail.files[0].source = "return 3"
    const poll = timers.mock.calls.find(([, delay]) => delay === 15000)![0] as () => void
    await act(async () => poll())
    const current = await slot.findByRole("button", { name: "Publish to library" })
    expect(current.hasAttribute("disabled")).toBe(true)
    fireEvent.click(button)
    expect(slot.inspection.rpcCalls.some(c => c.method === "publish")).toBe(false)
    expect(slot.inspection.rpcCalls.filter(c => c.method === "detail")).toHaveLength(2)
  })

  it("keeps selection and arguments on focus refresh and skips hidden polling", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
    let detail = workflow("ready")
    const slot = await tab({ ...fake(),
      catalog: () => ({ root: "/library", workspace: "/project",
        items: detail.version === revision ? [detail] : [workflow("local", revision, "another"), detail] }),
      detail: () => detail,
    })
    await slot.findByText("Run")
    fireEvent.change(slot.getByRole("textbox"), { target: { value: "42" } })
    detail = workflow("update", "b".repeat(64))
    fireEvent.focus(window)
    expect(slot.inspection.rpcCalls.filter(c => c.method === "catalog")).toHaveLength(1)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event("visibilitychange"))
    const run = await slot.findByText("Update and run")
    expect(slot.getByRole("heading", { name })).toBeTruthy()
    expect((slot.getByRole("textbox") as HTMLTextAreaElement).value).toBe("42")
    fireEvent.click(run)
    await slot.findByText("Check status")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "run", input: { threadId, name, revision: detail.revision, args: 42 } })
  })

  it("installs missing files without overwrite or a launch", async () => {
    const slot = await tab(fake("missing"))
    fireEvent.click(await slot.findByText("Install in project"))
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "install", input: { threadId, name, revision, overwrite: false } })
    expect(slot.inspection.rpcCalls.some(call => call.method === "run")).toBe(false)
  })

  it("rejects malformed JSON and checks the requested run in the same thread", async () => {
    const slot = await tab(fake())
    const run = await slot.findByText("Run")
    const editor = slot.getByRole("textbox")
    fireEvent.change(editor, { target: { value: "[" } })
    expect(run.hasAttribute("disabled")).toBe(true)
    fireEvent.change(editor, { target: { value: '{"topic":"draft"}' } })
    fireEvent.click(slot.getByText("Validate"))
    await slot.findByText("Valid")
    fireEvent.click(run)
    fireEvent.click(await slot.findByText("Check status"))
    await slot.findByText("Complete")
    expect(slot.inspection.rpcCalls.slice(-3)).toEqual([
      { method: "validate", input: { name, threadId, revision } },
      { method: "run", input: { name, threadId, revision, args: { topic: "draft" } } },
      { method: "status", input: { threadId, runId: "wfr_42" } },
    ])
  })

  it.each(["false", "null", "0", "[]", '"abc"'])("accepts native JSON input %s", async raw => {
    const slot = await tab(fake())
    const run = await slot.findByText("Run")
    fireEvent.change(slot.getByRole("textbox"), { target: { value: raw } })
    fireEvent.click(run)
    await slot.findByText("Check status")
    expect(slot.inspection.rpcCalls.at(-1)?.input).toEqual({ name, threadId, revision, args: JSON.parse(raw) })
  })

  it("displays RPC failures and never retries a launch implicitly", async () => {
    const slot = await tab({ ...fake(), run: () => { throw new Error("Launch not confirmed") } })
    fireEvent.click(await slot.findByText("Run"))
    await slot.findByText("Launch not confirmed")
    fireEvent.click(slot.getByText("Reload files"))
    await slot.findByText("Run")
    expect(slot.inspection.rpcCalls.filter(call => call.method === "run")).toHaveLength(1)
  })
})
