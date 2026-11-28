import { progressText } from '../../core/job-text'

Component({
  options: { styleIsolation: 'apply-shared' },
  properties: {
    kind: { type: String, value: 'cutout' },
    status: String,
    position: { type: Number, value: 1 },
    done: Number,
    total: Number,
    etaSeconds: Number,
    message: String,
  },
  data: { text: '' },
  observers: {
    'kind, status, position, done, total, message'(
      kind: string, status: string, position: number, done: number, total: number, message: string,
    ) {
      this.setData({
        text: progressText({ kind: kind === 'pdf' ? 'pdf' : 'cutout', status, position, done, total, message }),
      })
    },
  },
  methods: {
    cancel() {
      if (this.data.status === 'queued' || this.data.status === 'running') this.triggerEvent('cancel')
    },
  },
})
