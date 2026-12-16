import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app"
import { useState } from "react"
import type { Detail } from "../contract"
import { Notice } from "./Parts"
import { glyph, primary, quiet, text } from "./text"

export type Transfer = "install" | "import" | "publish" | "update"
type Direction = "push" | "pull"

function plan(detail: Detail, direction: Direction) {
  const pull = direction === "pull"
  const names = detail[direction]
  const issue = pull ? detail.pullError : detail.pushError
  if (!names.length || issue) return
  const changes = detail.files.filter(file => names.includes(file.name) && file.state !== "ready")
  if (!changes.length) return
  const overwrite = changes.some(file => file.state === "conflict" || file.state === (pull ? "changed" : "update"))
  const addsOnly = changes.every(file => file.state === (pull ? "missing" : "local"))
  const action: Transfer = pull ? addsOnly ? "install" : "update" : addsOnly ? "import" : "publish"
  return { direction, action, overwrite, names: changes.map(f => f.name + ".js") }
}

type Props = {
  detail: Detail
  disabled: boolean
  submit: (kind: Transfer, overwrite: boolean) => void
}

export function Transfers({ detail, disabled, submit }: Props) {
  const [consent, setConsent] = useState<Direction>()
  const plans = [plan(detail, "pull"), plan(detail, "push")].filter(p => p !== undefined)
    .sort((a, b) => Number(a.overwrite) - Number(b.overwrite))
  const labels = {
    install: text("Install in project", "Установить в проект"),
    update: text("Update project", "Обновить в проекте"),
    import: text("Import into library", "Импортировать в библиотеку"),
    publish: text("Publish to library", "Опубликовать в библиотеке"),
  }
  return <div className="space-y-2">
    {detail.state === "conflict" && <Notice>{text(
      "Compare the files above, then choose which copies to keep.",
      "Сравните файлы выше и выберите, какие версии сохранить.",
    )}</Notice>}
    {plans.map(({ direction, action, overwrite, names }) => {
      const pull = direction === "pull"
      const confirmed = consent === direction
      return <section key={direction} className="space-y-2 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap text-xs font-medium">
            {pull ? text("Library", "Библиотека") : text("Project", "Проект")}
            <Icon name="ArrowRight" className="size-3.5 text-muted-foreground" aria-hidden />
            {pull ? text("Project", "Проект") : text("Library", "Библиотека")}
          </h3>
          <button type="button" disabled={disabled || (overwrite && !confirmed)}
            className={overwrite ? quiet : primary}
            onClick={() => {
              if (disabled || (overwrite && !confirmed)) return
              setConsent(undefined)
              submit(action, overwrite)
            }}>
            <Icon name={pull ? "Download" : "Upload"} aria-hidden className={glyph} />
            {labels[action]}
          </button>
        </div>
        <p className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{names.join(", ")}</p>
        {overwrite && <label className="flex cursor-pointer items-start gap-2 text-sm">
          <input type="checkbox" checked={confirmed} disabled={disabled}
            onChange={event => setConsent(event.target.checked ? direction : undefined)}
            className="mt-0.5 size-4 shrink-0 accent-primary" />
          <span>{pull
            ? text("Replace the project edits with library copies.", "Заменить правки в проекте версиями из библиотеки.")
            : text("Replace the library edits with project copies.", "Заменить правки в библиотеке версиями из проекта.")}</span>
        </label>}
      </section>
    })}
    {detail.pullError && detail.files.some(f => f.name === detail.name && f.source !== null) &&
      <Notice alert>{text("Cannot update the project. ", "Проект не обновить. ")}{detail.pullError}</Notice>}
    {detail.pushError && detail.files.some(f => f.name === detail.name && f.existing !== null) &&
      <Notice alert>{text("Cannot update the library. ", "Библиотеку не обновить. ")}{detail.pushError}</Notice>}
  </div>
}
