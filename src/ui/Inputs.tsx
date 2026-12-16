import { experimental_Icon as Icon, experimental_SourceCode as SourceCode } from "@get-bb/plugin-sdk/app"
import { useId, useState } from "react"
import type { Detail } from "../contract"
import { Indicator, Notice } from "./Parts"
import { focus, glyph, text } from "./text"

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export function parseArgs(raw: string): { value?: Json; error?: string } {
  try {
    const value = JSON.parse(raw)
    if (new TextEncoder().encode(JSON.stringify(value)).length > 16384) {
      return { error: text("Keep arguments under 16 KiB.", "Размер параметров не должен превышать 16 КиБ.") }
    }
    return { value }
  } catch {
    return { error: text("Check the JSON syntax.", "Проверьте синтаксис JSON.") }
  }
}

type JsonProps = {
  value: string
  sample: string
  schema: Record<string, unknown>
  error?: string
  onChange: (value: string) => void
  disabled: boolean
}

export function JsonInput({ value, sample, schema, error, disabled, onChange }: JsonProps) {
  const id = useId()
  return <section className="space-y-2">
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="font-medium">{text("Arguments", "Параметры")} <span className="text-xs text-muted-foreground">JSON</span></label>
      <button type="button" className={`${focus} rounded px-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50`}
        disabled={disabled || value === sample} onClick={() => onChange(sample)}>
        {text("Reset", "Сбросить")}
      </button>
    </div>
    <textarea id={id} value={value} onChange={event => onChange(event.target.value)} disabled={disabled}
      rows={Math.min(10, Math.max(4, value.split("\n").length))} spellCheck={false} autoCorrect="off" autoCapitalize="none"
      aria-invalid={!!error} aria-describedby={error ? id + "-error" : undefined}
      className="block min-h-20 w-full resize-y rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 outline-none focus:border-ring aria-invalid:border-destructive" />
    {error && <p id={id + "-error"} role="alert" className="text-xs text-destructive">{error}</p>}
    {Object.keys(schema).length > 0 && <details>
      <summary className="cursor-pointer text-xs text-muted-foreground">{text("Input schema", "Схема параметров")}</summary>
      <pre className="mt-2 max-h-52 overflow-auto rounded-lg bg-muted p-3 text-xs">{JSON.stringify(schema, null, 2)}</pre>
    </details>}
  </section>
}

export function FileList({ detail }: { detail: Detail }) {
  const files = [...detail.files].sort((a, b) => Number(b.name === detail.name) - Number(a.name === detail.name))
  return <section className="min-w-0">
    <h3 className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
      <span className="font-medium">{text("Workflow files", "Файлы сценария")}</span>
      <code className="text-xs text-muted-foreground">.bb/workflows/</code>
    </h3>
    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border">
      {files.map(file => <Preview key={file.name} file={file} child={file.name !== detail.name} />)}
    </div>
  </section>
}

function Preview({ file, child }: { file: Detail["files"][number]; child: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const [project, setProject] = useState(false)
  const path = file.name + ".js"
  const canCompare = file.source !== null && file.existing !== null && file.source !== file.existing
  const content = (canCompare && project ? file.existing : file.source) ?? file.existing
  return <div>
    <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
      title={text("Preview source", "Показать исходный код")}
      className={`${focus} flex w-full flex-wrap items-center gap-2 px-2.5 py-2 text-left hover:bg-accent`}>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} className={`${glyph} text-muted-foreground`} aria-hidden />
        <span className="min-w-0">
          <code className="block truncate text-xs">{path}</code>
          {child && <span className="text-xs text-muted-foreground">{text("Dependency", "Зависимость")}</span>}
        </span>
      </span>
      <Indicator state={file.state} />
    </button>
    {expanded && <div className="border-t border-border">
      {canCompare && <div className="flex gap-1 p-1.5">
        {[false, true].map(local => <button key={String(local)} type="button" onClick={() => setProject(local)}
          aria-pressed={project === local}
          className={`${focus} rounded-md px-2 py-1 text-xs ${project === local ? "bg-secondary font-medium text-secondary-foreground" : "text-muted-foreground hover:bg-accent"}`}>
          {local ? text("Project", "Проект") : text("Library", "Библиотека")}
        </button>)}
      </div>}
      <div className="max-h-80 overflow-auto text-xs">
        {content === null ? <Notice alert>{text("File unavailable", "Файл недоступен")}</Notice> :
          <SourceCode path={path} content={content} />}
      </div>
    </div>}
  </div>
}
