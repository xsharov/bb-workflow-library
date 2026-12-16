export function text(en: string, ru: string) {
  return typeof navigator !== "undefined" && /^ru(?:-|$)/i.test(navigator.language) ? ru : en
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

export const focus = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
export const button = `${focus} inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50`
export const quiet = `${button} border border-border bg-background hover:bg-accent disabled:hover:bg-background`
export const primary = `${button} bg-primary text-primary-foreground hover:bg-primary/90`
export const glyph = "size-4 shrink-0"
