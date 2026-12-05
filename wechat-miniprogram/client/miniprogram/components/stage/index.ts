Component({
  options: { multipleSlots: true, virtualHost: true },
  properties: {
    empty: Boolean,
    ratio: { type: String, value: 'auto' },
  },
})
