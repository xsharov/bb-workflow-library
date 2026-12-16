import { experimental_Icon as Icon, useRpc } from "@get-bb/plugin-sdk/app"
import { useEffect, useRef, useState } from "react"
import type { ActionResult, Detail, Entry, rpcContract } from "../contract"
import { FileList, JsonInput, parseArgs } from "./Inputs"
import { Indicator, Notice } from "./Parts"
import { Transfers, type Transfer } from "./Transfers"
import { focus, glyph, message, primary, quiet, text } from "./text"

type Props = {
  threadId: string
  entry: Entry
  workspace: string
  version: number
  stale: boolean
  refresh: () => void
  setBusy: (busy: boolean) => void
}

type Action = Transfer | "validate" | "run" | "status"

export function Workflow({ entry, threadId, workspace, version, stale, refresh, setBusy }: Props) {
  const rpc = useRpc<typeof rpcContract>()
  const api = useRef(rpc)
  api.current = rpc
  const key = JSON.stringify([threadId, workspace, version, entry.name, entry.state, entry.version])
  const [snapshot, setSnapshot] = useState<{ key: string; value: Detail }>()
  const detail = snapshot?.key === key ? snapshot.value : undefined
  const [action, setAction] = useState<Action>()
  const [issue, setIssue] = useState("")
  const [result, setResult] = useState<ActionResult>()
  const [runId, setRunId] = useState("")
  const [args, setArgs] = useState<string>()
  const locked = useRef(false)
  const item = detail ?? entry
  const ready = detail?.state === "ready"
  const canRun = ready || !!(detail && (detail.state === "missing" || detail.state === "update")
    && !detail.pullError && detail.pull.length && detail.files.every(file =>
      !detail.pull.includes(file.name) || ["ready", "update", "missing"].includes(file.state)))
  const disabled = !!action || stale
  const sample = JSON.stringify(detail ? detail.sample : {}, null, 2)
  const rawArgs = args ?? sample
  const parsed = parseArgs(rawArgs)

  useEffect(() => {
    let active = true
    setSnapshot(undefined)
    setIssue("")
    if (entry.state === "invalid") return
    api.current.call("detail", { threadId, name: entry.name }).then(value => {
      if (active) setSnapshot({ key, value })
    }).catch(reason => {
      if (active) setIssue(message(reason))
    })
    return () => { active = false }
  }, [threadId, entry.name, entry.state, key])

  async function perform(kind: Action, overwrite = false) {
    if (locked.current || disabled || !detail || (kind === "run" && (!canRun || parsed.value === undefined))) return
    const request = { name: entry.name, threadId, revision: detail.revision }
    locked.current = true
    setAction(kind)
    setBusy(true)
    setIssue("")
    setResult(undefined)
    try {
      const output = kind === "validate" ? await rpc.call("validate", request) :
        kind === "run" ? await rpc.call("run", { ...request, args: parsed.value! }) :
        kind === "status" ? await rpc.call("status", { threadId, runId }) :
        kind === "import" ? await rpc.call("import", request) :
        await rpc.call(kind, { ...request, overwrite })
      if (kind === "run") setRunId(output.runId ?? "")
      setResult(output)
      if (kind !== "validate" && kind !== "status" && (kind !== "run" || !ready)) refresh()
    } catch (reason) {
      setIssue(message(reason))
    } finally {
      setBusy(false)
      setAction(undefined)
      locked.current = false
    }
  }

  return <article className="flex min-w-0 flex-col gap-4">
    <header>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{item.name}</h2>
        <Indicator state={item.state} />
      </div>
      {item.description && <p className="mt-1.5 leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{item.description}</p>}
      <div className="mt-3 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Icon name="Folder" className={glyph} aria-hidden />
        <span className="min-w-0 truncate [direction:rtl] [text-align:left]" title={workspace}><bdi dir="ltr">{workspace}</bdi></span>
      </div>
    </header>
    {item.error && <Notice alert>{item.error}</Notice>}
    {!detail && !issue && !item.error && <Notice>{text("Inspecting files…", "Сверяем файлы…")}</Notice>}
    {detail && detail.state !== "invalid" && <>
      <FileList detail={detail} />
      {!ready && !stale && <Transfers key={detail.revision} detail={detail} disabled={disabled} submit={perform} />}
      {canRun && <>
        <JsonInput sample={sample} schema={detail.inputSchema} value={rawArgs} onChange={setArgs}
          disabled={!!action} error={parsed.error} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {ready && <button type="button" className={quiet} disabled={disabled} onClick={() => void perform("validate")}>
            <Icon name="Check" className={glyph} aria-hidden />
            {text("Validate", "Проверить")}
          </button>}
          <button type="button" className={primary} disabled={disabled || parsed.value === undefined} onClick={() => void perform("run")}>
            <Icon name="Play" className={glyph} aria-hidden />
            {ready ? text("Run", "Запустить") : detail.state === "missing"
              ? text("Install and run", "Установить и запустить") : text("Update and run", "Обновить и запустить")}
          </button>
        </div>
      </>}
    </>}
    {action && <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Icon name="Loader" className={`${glyph} animate-spin`} aria-hidden />
      {{ install: text("Installing…", "Устанавливаем…"), validate: text("Validating…", "Проверяем…"),
        update: text("Updating project…", "Обновляем проект…"), import: text("Importing…", "Импортируем…"),
        publish: text("Publishing to library…", "Публикуем в библиотеке…"),
        run: text("Starting workflow…", "Запускаем сценарий…"), status: text("Checking run…", "Получаем статус…") }[action]}
    </div>}
    {issue && <div className="rounded-lg border border-destructive/40 p-3 text-destructive" role="alert">
      <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{issue}</div>
      <button type="button" className={`${focus} mt-2 rounded underline underline-offset-2`} onClick={refresh}>
        {text("Reload files", "Перечитать файлы")}
      </button>
    </div>}
    {(runId || result) && <footer className="space-y-2 border-t border-border pt-3">
      {result && <p role="status" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{result.message}</p>}
      {runId && <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{runId}</code>
        <button type="button" className={quiet} disabled={disabled || !detail} onClick={() => void perform("status")}>
          {text("Check status", "Статус запуска")}
        </button>
      </div>}
      {result && Object.keys(result.data).length > 0 && <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{text("Details", "Подробности")}</summary>
        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-xs [overflow-wrap:anywhere]">
          {JSON.stringify(result.data, null, 2)}
        </pre>
      </details>}
    </footer>}
  </article>
}
