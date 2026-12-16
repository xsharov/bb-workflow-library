import { experimental_Icon as Icon, useRpc } from "@get-bb/plugin-sdk/app"
import { useId, useRef, useState } from "react"
import type { Catalog, rpcContract } from "../contract"
import { glyph, message, primary, quiet, text } from "./text"

type Props = {
  threadId: string
  catalog: Catalog
  busy: boolean
  stale: boolean
  setBusy: (busy: boolean) => void
  cancel: () => void
  saved: (name: string) => void
}

function template(name: string) {
  return `export const meta = {
  name: ${JSON.stringify(name || "new-workflow")},
  description: ${JSON.stringify(text("Count the words in a message", "Посчитать слова в сообщении"))},
  inputSchema: {
    type: "object",
    properties: { message: { type: "string" } },
    required: ["message"]
  }
}

return { words: args.message.split(/\\s+/).filter(Boolean).length }
`
}

export function NewWorkflow({ threadId, catalog, busy, stale, setBusy, cancel, saved }: Props) {
  const id = useId()
  const api = useRpc<typeof rpcContract>()
  const [name, setName] = useState("")
  const [draft, setDraft] = useState<string>()
  const [issue, setIssue] = useState("")
  const locked = useRef(false)
  const source = draft ?? template(name)
  const duplicate = catalog.items.some(item => item.name === name)
  const valid = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)
  const tooLarge = new TextEncoder().encode(source).length > 524288
  const disabled = stale || busy || duplicate || !valid || !source.trim() || tooLarge

  async function create() {
    if (disabled || locked.current) return
    locked.current = true
    setBusy(true)
    setIssue("")
    try {
      await api.call("save", { threadId, name, source })
      saved(name)
    } catch (error) {
      setIssue(message(error))
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  return <form className="flex min-w-0 flex-col gap-4" onSubmit={event => { event.preventDefault(); void create() }}>
    <header>
      <h2 className="text-xl font-semibold tracking-tight">{text("New workflow", "Новый сценарий")}</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        {text("Save a JavaScript file in your library. You can install it in the project afterwards.",
          "Сохраните JavaScript в библиотеке. Затем сценарий можно установить в проект.")}
      </p>
    </header>
    <div>
      <label className="font-medium" htmlFor={id}>{text("Workflow name", "Имя сценария")}</label>
      <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-border bg-background px-3 focus-within:ring-2 focus-within:ring-ring">
        <input autoFocus autoComplete="off" id={id} value={name} onChange={event => setName(event.target.value)}
          placeholder="word-count" maxLength={64} spellCheck={false} disabled={busy}
          className="h-9 min-w-0 flex-1 bg-transparent font-mono text-xs outline-none" />
        <span className="font-mono text-xs text-muted-foreground">.js</span>
      </div>
      {duplicate ? <p role="alert" className="mt-1.5 text-xs text-destructive">
        {text("Already in the project or library. Choose another name.", "Уже есть в проекте или библиотеке. Выберите другое имя.")}
      </p> : <p className={`mt-1.5 text-xs ${name && !valid ? "text-destructive" : "text-muted-foreground"}`}>
        {text("Use a lowercase name like word-count. Match meta.name in the source.", "Например, word-count. Имя должно совпадать с meta.name в коде.")}
      </p>}
    </div>
    <div>
      <label className="font-medium" htmlFor={id + "-source"}>{text("JavaScript source", "Код JavaScript")}</label>
      <textarea id={id + "-source"} spellCheck={false} rows={16} disabled={busy} autoCorrect="off" autoCapitalize="none"
        className="mt-1.5 block min-h-40 w-full resize-y rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 outline-none focus:border-ring"
        value={source} onChange={event => setDraft(event.target.value)} />
      {tooLarge && <p className="mt-1.5 text-xs text-destructive">{text("Exceeds 512 KiB.", "Больше 512 КиБ.")}</p>}
    </div>
    {issue && <p role="alert" className="whitespace-pre-wrap text-destructive [overflow-wrap:anywhere]">{issue}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={quiet} onClick={cancel} disabled={busy}>{text("Cancel", "Отмена")}</button>
      <button type="submit" className={primary} disabled={disabled}>
        <Icon name={busy ? "Loader" : "Save"} aria-hidden className={`${glyph} ${busy ? "animate-spin" : ""}`} />
        {text("Save to library", "Сохранить в библиотеку")}
      </button>
    </div>
  </form>
}
