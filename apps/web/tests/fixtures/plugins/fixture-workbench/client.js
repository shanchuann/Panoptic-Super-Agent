/** Test-only collaboration projection, mounted through the Host Loader. */
window.__ModuleLoader__.load({
  id: '@fixture/workbench',
  factory() {
    return {
      inject: ['workspaces'],
      apply(ctx) {
        const listeners = new Set()
        let read = { status: 'ready', projection: { members: [], tasks: [], teamEvents: [], projectEvents: [] } }
        const getSnapshot = () => ({
          enabled: true,
          projects: new Map(ctx.workspaces.list.getSnapshot().items.map(item => [item.workspaceId, read])),
        })
        const notify = () => { for (const listener of listeners) listener() }
        ctx.provide('projectWorkbench', {
          snapshot: { getSnapshot, subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } } },
          retry() {},
        })
        ctx.effect(() => {
          const update = event => { read = event.detail; notify() }
          const unsubscribe = ctx.workspaces.list.subscribe(notify)
          document.addEventListener('fixture-workbench-read', update)
          return () => { unsubscribe(); document.removeEventListener('fixture-workbench-read', update) }
        })
      },
    }
  },
})
