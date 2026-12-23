import { paperTint } from '../../core/color'

interface Paper { id: number; tint: string }

Component({
  options: { multipleSlots: true, virtualHost: true },
  properties: {
    empty: Boolean,
    // 空页面让影棚占满导航栏和操作区之间的高度。
    fill: Boolean,
    // 背景纸的颜色。留空时不挂纸卷。
    paper: String,
    // 数值每次变化，快门打开一次。
    shutter: Number,
  },
  data: { papers: [] as Paper[], shutters: [] as number[], blades: [0, 1, 2, 3, 4, 5] },
  observers: {
    paper(color: string) {
      const tint = color ? paperTint(color) : ''
      const current = this.data.papers[this.data.papers.length - 1]
      if (tint === (current?.tint ?? '')) return
      // 新纸从卷轴放下来盖住旧纸，旧纸留到下一次换色。
      this.setData({ papers: tint ? [...(current ? [current] : []), { id: (current?.id ?? 0) + 1, tint }] : [] })
    },
    shutter(count: number) {
      if (count) this.setData({ shutters: [count] })
    },
  },
  methods: {
    shutterOpened() {
      this.setData({ shutters: [] })
    },
  },
})
