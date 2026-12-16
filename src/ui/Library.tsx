import {
  experimental_Icon as Icon,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app"
import { useEffect, useRef, useState } from "react"
import type { Catalog, Entry, rpcContract } from "../contract"
import { focus, glyph, message, text } from "./text"
import { Indicator, Notice } from "./Parts"
import { Workflow } from "./Workflow"

export default function Library({ threadId }: { threadId?: string }) {
  return <section className="@container flex h-full min-h-0 min-w-0 flex-col text-sm text-foreground">
    {threadId ? <Browser key={threadId} threadId={threadId} /> : <Page />}
  </section>
}

function Page() {
  const { threadId: current } = useBbContext()
  const { threads, status } = useSidebarThreads()
  const navigate = useBbNavigate()
  const [picked, setPicked] = useState(current)
  const [locked, setLocked] = useState(false)
  const available = threads.filter(t => t.projectId && t.environment && !t.isHidden && !t.isArchived)
  const selected = available.find(t => t.id === picked)
  const initial = available[0]?.id

  useEffect(() => {
    if (!picked && initial) setPicked(initial)
  }, [picked, initial])

  if (!initial) {
    return <Notice>{status === "loading" ? text("Loading threads…", "Загружаем чаты…") :
      text("Open a project thread to use the workflow library.", "Откройте чат проекта для работы со сценариями.")}</Notice>
  }

  return <>
    <header className="flex items-center gap-2 border-b border-border px-3 py-2.5 @2xl:px-5">
      <Icon name="MessageSquare" aria-hidden className={`${glyph} text-muted-foreground`} />
      <label className="shrink-0 text-xs font-medium text-muted-foreground">
        {text("Thread", "Чат")}
      </label>
      <select value={selected?.id ?? ""} disabled={locked} onChange={event => setPicked(event.target.value)}
        aria-label={text("Project thread", "Чат проекта")}
        className={`${focus} min-h-8 min-w-0 flex-1 truncate rounded-lg border border-border bg-background px-2 text-sm`}>
        {!selected && <option value="">{text("Choose a project thread", "Выберите чат проекта")}</option>}
        {available.map(t => <option key={t.id} value={t.id}>
          {[t.host?.name, t.environment?.name, t.displayTitle || t.title || t.id].filter(Boolean).join(" · ")}
        </option>)}
      </select>
      {selected && <button type="button" className={`${focus} rounded-lg p-2 hover:bg-accent`}
        title={text("Open thread", "Открыть чат")} aria-label={text("Open thread", "Открыть чат")}
        onClick={() => navigate.toThread(selected.id)}>
        <Icon name="ArrowUpRight" className={glyph} aria-hidden />
      </button>}
    </header>
    {selected && <Browser key={selected.id} threadId={selected.id} lockThread={setLocked} />}
  </>
}

function Browser({ threadId, lockThread }: { threadId: string; lockThread?: (busy: boolean) => void }) {
  const rpc = useRpc<typeof rpcContract>()
  const api = useRef(rpc)
  api.current = rpc
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState("")

  useEffect(() => {
    let active = true
    setLoading(true)
    setError("")
    api.current.call("catalog", { threadId }).then(value => {
      if (active) setCatalog(value)
    }).catch(reason => {
      if (active) setError(message(reason))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [threadId, version])

  useEffect(() => {
    lockThread?.(busy)
    return () => lockThread?.(false)
  }, [busy, lockThread])

  const search = query.trim().toLowerCase()
  const results = catalog?.items.filter(w => `${w.name} ${w.description}`.toLowerCase().includes(search)) ?? []
  const selected = results.find(w => w.name === picked) ?? results[0]
  const refresh = () => setVersion(n => n + 1)

  return <div className="flex min-h-0 flex-1 flex-col overflow-y-auto @2xl:flex-row @2xl:overflow-hidden">
    <aside className="shrink-0 border-b border-border bg-muted/20 @2xl:flex @2xl:w-[32%] @2xl:max-w-80 @2xl:flex-col @2xl:border-r @2xl:border-b-0">
      <div className="flex items-center gap-1.5 px-3 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-background px-2.5 focus-within:ring-1 focus-within:ring-ring">
          <Icon name="Search" aria-hidden className={`${glyph} text-muted-foreground`} />
          <input type="search" value={query} disabled={busy} onChange={event => setQuery(event.target.value)}
            placeholder={text("Search workflows", "Поиск сценариев")} aria-label={text("Search workflows", "Поиск сценариев")}
            className="h-8 min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground" />
        </div>
        <button type="button" onClick={refresh} disabled={loading || busy} aria-label={text("Refresh", "Обновить список")}
          className={`${focus} rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground`}
          title={text("Refresh library", "Обновить библиотеку")}>
          <Icon name="RefreshCw" aria-hidden className={`${glyph} ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>
      {catalog && <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate [direction:rtl] [text-align:left]" title={catalog.root}>
          <bdi dir="ltr">{catalog.root}</bdi>
        </span>
        <span className="tabular-nums">{results.length}{search && ` / ${catalog.items.length}`}</span>
      </div>}
      {error ? <Notice alert>{error}</Notice> : !catalog ? <Notice>{text("Loading workflows…", "Загружаем сценарии…")}</Notice> :
        !results.length ? <Notice>{search ? text("No matches", "Ничего не найдено") :
          text("Save a .js workflow in this folder and refresh.", "Сохраните сценарий .js в этой папке и обновите список.")}</Notice> :
        <nav className="max-h-44 overflow-y-auto px-2 pb-2 @2xl:min-h-0 @2xl:max-h-none" aria-label={text("Workflows", "Сценарии")}>
          {results.map(item => <Row key={item.name} item={item} active={selected?.name === item.name}
            disabled={busy} choose={() => setPicked(item.name)} />)}
        </nav>}
    </aside>
    {catalog && !error && selected && <div className="min-w-0 flex-1 @2xl:overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl p-4 @2xl:p-6">
        <Workflow key={selected.name} entry={selected} threadId={threadId} workspace={catalog.workspace}
          version={version} refresh={refresh} setBusy={setBusy} />
      </div>
    </div>}
  </div>
}

function Row({ item, active, disabled, choose }: { item: Entry; active: boolean; disabled: boolean; choose: () => void }) {
  return <button type="button" aria-pressed={active} disabled={disabled} onClick={choose}
    className={`${focus} mb-1 flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${active
      ? "border-border bg-card shadow-sm" : "border-transparent hover:bg-accent"}`}>
    <span className="flex w-full items-center gap-2">
      <Icon name="Workflow" aria-hidden className={`${glyph} ${active ? "text-primary" : "text-muted-foreground"}`} />
      <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
      <Indicator state={item.state} compact />
    </span>
    {!!item.description && <span className="line-clamp-1 break-words pl-6 text-xs leading-4 text-muted-foreground @2xl:line-clamp-2">
      {item.description}
    </span>}
  </button>
}
