import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app"

const Library = experimental_lazy(() => import("./ui/Library"))

export default definePluginApp(app => {
  app.slots.navPanel({
    id: "library",
    path: "library",
    title: "Workflow Library",
    icon: "Workflow",
    component: () => <Library />,
  })

  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "library",
    title: "Workflow Library",
    icon: "Workflow",
    layout: "flush",
    component: ({ threadId }) => <Library threadId={threadId} />,
  })
})
