import { registerWorkCanvas, unregisterWorkCanvas } from '../../services/canvas'

interface WorkCanvasInstance {
  workCanvasState?: { visible: boolean; node?: WechatMiniprogram.Canvas }
}

Component<{}, {}, {}, [], WorkCanvasInstance>({
  lifetimes: {
    attached() {
      this.workCanvasState = { visible: true }
    },
    ready() {
      const state = this.workCanvasState
      if (!state) return

      this.createSelectorQuery().select('.work-canvas').fields({ node: true }, (result) => {
        if (this.workCanvasState !== state || !result?.node) return

        const node = result.node as WechatMiniprogram.Canvas
        state.node = node
        if (state.visible) {
          registerWorkCanvas(node, this)
          this.triggerEvent('canvasready')
        }
      }).exec()
    },
    detached() {
      const node = this.workCanvasState?.node
      this.workCanvasState = undefined
      if (node) unregisterWorkCanvas(node)
    },
  },
  pageLifetimes: {
    show() {
      const state = this.workCanvasState
      if (!state) return

      state.visible = true
      if (state.node) {
        registerWorkCanvas(state.node, this)
        this.triggerEvent('canvasready')
      }
    },
    hide() {
      const state = this.workCanvasState
      if (!state) return

      state.visible = false
      if (state.node) unregisterWorkCanvas(state.node)
    },
  },
})
