import { experimental_Icon as Icon } from "@get-bb/plugin-sdk/app"
import type { ReactNode } from "react"
import type { Entry } from "../contract"
import { glyph, text } from "./text"

export function Notice({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return <div role={alert ? "alert" : "status"} className={`m-3 flex items-start gap-2 rounded-lg p-3 text-sm [overflow-wrap:anywhere] ${alert
    ? "bg-destructive/10 text-destructive" : "bg-muted/50 text-muted-foreground"}`}>
    <Icon name={alert ? "AlertCircle" : "Info"} aria-hidden className={`${glyph} mt-0.5`} />
    <div>{children}</div>
  </div>
}

export function Indicator({ state, compact }: { state: Entry["state"]; compact?: boolean }) {
  const [icon, label, style] = {
    missing: ["Download", text("Not installed", "Не установлен"), "text-muted-foreground"],
    ready: ["CheckCircle", text("Installed", "Установлен"), "text-primary"],
    changed: ["GitCompare", text("Files differ", "Есть отличия"), "text-foreground"],
    invalid: ["AlertTriangle", text("Invalid", "Ошибка"), "text-destructive"],
  }[state]
  return <span title={label} className={`inline-flex shrink-0 items-center gap-1 text-xs ${style}`}>
    <Icon name={icon} className="size-3.5" aria-hidden />
    <span className={compact ? "sr-only" : ""}>{label}</span>
  </span>
}
