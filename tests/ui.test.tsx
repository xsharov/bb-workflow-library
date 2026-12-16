// @vitest-environment jsdom
import { fireEvent, cleanup, waitFor } from "@testing-library/react"
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app"
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app"
import type { ComponentType } from "react"
import { afterEach, describe, expect, it } from "vitest"
import { rpcContract, type Detail } from "../src/contract"

afterEach(cleanup)

const threadId = "current"
const revision = "a".repeat(64)
const name = "draft"

function fake(state: "ready" | "changed" | "missing" = "ready"): PluginRpcTestHandlers<typeof rpcContract> {
  const workflow = (): Detail => ({
    name, state, description: "Draft an outline", dependencies: ["read"], revision,
    inputSchema: { type: "object" }, sample: { topic: "start" },
    files: ["read", name].map(file => ({
      name: file, state, source: "return 1", existing: state === "ready" ? "return 1" : state === "changed" ? "return 2" : null,
    })),
  })
  return {
    catalog: () => ({ root: "/library", workspace: "/project", items: [workflow()] }),
    detail: workflow,
    install: () => {
      state = "ready"
      return { message: "Files installed", data: {} }
    },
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
    expect(slot.inspection.rpcCalls).toContainEqual({ method: "install", input: { threadId, name, revision, overwrite: true } })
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
