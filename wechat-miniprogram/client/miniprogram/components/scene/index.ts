import { SCENES, type SceneLayer } from './layers'

Component({
  properties: { name: String },
  data: { layers: [] as SceneLayer[] },
  observers: {
    name(name: string) {
      this.setData({ layers: SCENES[name] ?? [] })
    },
  },
})
