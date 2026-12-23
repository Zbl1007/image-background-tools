import { readFileSync } from 'node:fs'
import { cutoutStore } from '../miniprogram/pages/cutout/store'
import { exportStore } from '../miniprogram/pages/export/store'
import { decodeSpec, encodeSpec, describeSpec } from '../miniprogram/core/photo-spec'

vi.mock('../miniprogram/services/cutout-api', () => ({}))

interface ExportPage {
  data: { showFit: boolean; cropAxis: string; requirementSummary: string; warnings: string[]; hasSource: boolean; specOnly: boolean;
    sizes: { label: string }[]; colors: { hex: string }[]; printSummary: string; printError: string }
  onLoad(options?: { mode: string }): void
  onShow(): void
  onUnload(): void
  onShareAppMessage(): { path: string; title: string; imageUrl: string }
  editRequirements(event: { detail: { value: string } }): void
  applyRequirements(): void
  toggleRequirements(): void
  toggleExtra(event: { currentTarget: { dataset: { value: string } } }): void
  toggleChoice(event: { currentTarget: { dataset: { group: string; index: number } } }): void
}

let definition: ExportPage

beforeAll(async () => {
  vi.stubGlobal('Page', (page: ExportPage) => { definition = page })
  await import('../miniprogram/pages/export/index')
})

beforeEach(() => {
  vi.stubGlobal('wx', { getFileSystemManager: () => ({ unlink: vi.fn() }), setNavigationBarTitle: vi.fn() })
})

afterEach(async () => {
  await cutoutStore.setPhoto(null)
  vi.unstubAllGlobals()
})

function openExport(mode = '') {
  const page = {
    ...definition,
    data: { ...definition.data },
    setData(patch: object) { Object.assign(this.data, patch) },
  }
  page.onLoad({ mode })
  page.onShow()
  return page
}

test('export offers cropping only when needed and shows the axis with room to move', async () => {
  await cutoutStore.setPhoto({ path: 'photo.jpg', width: 640, height: 800 })
  const page = openExport()
  try {
    expect(page.data).toMatchObject({ showFit: false, cropAxis: '' })
    exportStore.setPreset('295x413')
    expect(page.data).toMatchObject({ showFit: true, cropAxis: 'x' })
    exportStore.setFit('contain')
    expect(page.data).toMatchObject({ showFit: true, cropAxis: '' })
    exportStore.setFit('cover')
    expect(page.data.cropAxis).toBe('x')
    exportStore.setLockRatio(false)
    exportStore.setWidth(413)
    expect(page.data.cropAxis).toBe('y')
    exportStore.setHeight(0)
    expect(page.data).toMatchObject({ showFit: false, cropAxis: '' })
  } finally {
    page.onUnload()
    await cutoutStore.setPhoto(null)
  }
})

test('editing a notice requires confirmation and sharing without a photo uses a static cover and only a code', async () => {
  const page = openExport('spec')
  try {
    expect(page.data).toMatchObject({ specOnly: true, hasSource: false, showFit: true })
    expect(exportStore.validationError).toBeNull()
    page.toggleRequirements()
    page.editRequirements({ detail: { value: '蓝底或红底 295×413 JPG 10–20KB' } })
    expect(page.data.requirementSummary).toContain('295')
    expect(page.data.warnings.length).toBeGreaterThan(0)
    page.toggleRequirements()
    expect(exportStore.state.limitKB).toBeNull()
    page.toggleRequirements()
    page.editRequirements({ detail: { value: '某某学校私密报名通知 蓝底 295×413 JPG 10–20KB' } })
    expect(exportStore.state.limitKB).toBeNull()
    page.applyRequirements()
    const spec = { width: 295, height: 413, format: 'jpg', fit: 'cover', minKB: 10, limitKB: 20, color: '#438EDB' } as const
    expect(page.onShareAppMessage()).toEqual({
      title: describeSpec(spec), path: `/pages/cutout/index?spec=${encodeSpec(spec)}`, imageUrl: '/assets/portrait.jpg',
    })
    expect(decodeSpec(exportStore.specCode)).toEqual(spec)
    await expect(exportStore.generate(false)).rejects.toThrow('选择照片')
    exportStore.setMin(21)
    expect(exportStore.specCode).toBe('')
    expect(page.onShareAppMessage().path).toBe('/pages/cutout/index')
  } finally {
    page.onUnload()
  }
})

test('invalid notices clear pending changes while harmless warnings allow confirmation', () => {
  const page = openExport('spec')
  try {
    const initial = exportStore.draft
    page.toggleRequirements()
    for (const [value, reason] of [
      ['蓝底 480×640 PNG 最小 30 KB，最大 20 KB', '下限不能超过上限'],
      ['1.bad.413.png.0.20.cover.438EDB', '规格码无效'],
    ]) {
      page.editRequirements({ detail: { value: '白底 480x640 PNG 15KB以内' } })
      expect(page.data.requirementSummary).toContain('480')
      page.editRequirements({ detail: { value } })
      expect(page.data.warnings.join('')).toContain(reason)
      expect(page.data.requirementSummary).toBe('')
      page.applyRequirements()
      expect(exportStore.draft).toEqual(initial)
    }
    page.editRequirements({ detail: { value: '蓝底或红底 480×640 PNG 不能小于10KB' } })
    expect(page.data.warnings.length).toBeGreaterThan(0)
    expect(page.data.requirementSummary).toContain('480')
    page.applyRequirements()
    expect(exportStore.draft).toMatchObject({ width: 480, height: 640, format: 'png', minKB: 10, limitKB: null, color: null })
  } finally {
    page.onUnload()
  }
})

test('a pasted portrait preset fills its frame, while a size limit alone preserves the chosen crop', async () => {
  await cutoutStore.setPhoto({ path: 'work.jpg', width: 852, height: 480 })
  const page = openExport()
  try {
    page.toggleRequirements()
    page.editRequirements({ detail: { value: '白底，295 × 413，JPG，10–20 KB' } })
    expect(page.data.requirementSummary).toContain('裁剪填满')
    page.applyRequirements()
    expect(exportStore.state).toMatchObject({ preset: '295x413', fit: 'cover', minKB: 10, limitKB: 20 })
    exportStore.setCrop(0.15, 0.5)
    page.toggleRequirements()
    page.editRequirements({ detail: { value: '上限 25KB' } })
    page.applyRequirements()
    expect(exportStore.state).toMatchObject({ fit: 'cover', cropX: 0.15, limitKB: 25 })
    page.toggleRequirements()
    page.editRequirements({ detail: { value: encodeSpec({ ...exportStore.state, fit: 'contain' }) } })
    page.applyRequirements()
    expect(exportStore.state.fit).toBe('contain')
  } finally {
    page.onUnload()
  }
})

test('the same photo keeps framing when returning to change color, a new one starts centered', async () => {
  const first = { path: 'personal.jpg', width: 640, height: 800 }
  await cutoutStore.setPhoto(first)
  cutoutStore.state = { ...cutoutStore.state, maskPath: 'my-mask.png' }
  const page = openExport()
  const spec = { width: 295, height: 413, format: 'jpg', fit: 'cover', minKB: 10, limitKB: 20, color: '#FFFFFF' } as const
  page.toggleRequirements()
  page.editRequirements({ detail: { value: encodeSpec(spec) } })
  page.applyRequirements()
  exportStore.setCrop(0.25, 0.9)
  exportStore.setLockRatio(false)
  page.onUnload()
  cutoutStore.setColor('#438edb')
  const reopened = openExport()
  expect(exportStore.state).toMatchObject({ ...spec, color: '#438EDB', cropX: 0.25, cropY: 0.9, lockRatio: false, result: null })
  expect(reopened.onShareAppMessage().path).toBe(`/pages/cutout/index?spec=${encodeSpec({ ...spec, color: '#438EDB' })}`)
  reopened.onUnload()
  await cutoutStore.setPhoto({ ...first })
  const fresh = openExport()
  expect(exportStore.state).toMatchObject({ width: 640, height: 800, cropX: 0.5, cropY: 0.5, lockRatio: true, limitKB: null })
  fresh.onUnload()
})

test('a new shared spec supersedes the draft just once and preserves the recipient’s color when unspecified', async () => {
  await cutoutStore.setPhoto({ path: 'source.jpg', width: 640, height: 800 })
  cutoutStore.state = { ...cutoutStore.state, maskPath: 'alpha.png', color: '#438EDB' }
  const original = openExport()
  exportStore.setCrop(0.75, 0.25)
  original.onUnload()
  cutoutStore.acceptSpec({ width: 295, height: 413, format: 'jpg', fit: 'cover', minKB: 10, limitKB: 20, color: null })
  const shared = openExport()
  expect(exportStore.state).toMatchObject({ width: 295, height: 413, cropX: 0.5, cropY: 0.5, color: '#438EDB' })
  const choose = (group: string, index: number) => shared.toggleChoice({ currentTarget: { dataset: { group, index } } })
  shared.toggleExtra({ currentTarget: { dataset: { value: 'batch' } } })
  expect(shared.data.sizes.filter(item => item.label === '295 × 413')).toHaveLength(1)
  expect(shared.data.colors.map(item => item.hex)).toEqual(['#438EDB', '#FFFFFF', '#D94646'])
  choose('sizes', 1)
  choose('colors', 1)
  choose('colors', 2)
  expect(exportStore.state.batch).toHaveLength(6)
  shared.toggleExtra({ currentTarget: { dataset: { value: 'print' } } })
  expect(shared.data.printSummary).toContain('25.0 × 35.0 mm')
  expect(shared.data.printSummary).toContain('10 张')
  exportStore.setWidth(2000)
  expect(shared.data.printError).toContain('放不下')
  exportStore.setWidth(590)
  shared.onUnload()
  const edited = openExport()
  expect(exportStore.state).toMatchObject({ width: 590, height: 826, color: '#438EDB' })
  edited.onUnload()
})

test('check sheet opens the exact output file and locks preview, save and back while saving', async () => {
  const register = vi.fn<(component: { methods: { preview(): Promise<void>; back(): void; save(): void; retryJpg(): void } }) => void>()
  const previewImage = vi.fn(({ success }: WechatMiniprogram.PreviewImageOption) => success?.({ errMsg: 'ok' }))
  vi.stubGlobal('Component', register)
  vi.stubGlobal('wx', { previewImage })
  await import('../miniprogram/components/check-sheet/index')
  const sheet = {
    ...register.mock.calls[0][0].methods,
    data: { show: true, imagePath: 'actual.jpg', ok: true, saving: false, canRetryJpg: false },
    setData: vi.fn(), triggerEvent: vi.fn(),
  }
  await sheet.preview()
  expect(previewImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ urls: ['actual.jpg'], current: 'actual.jpg' }))
  sheet.save()
  sheet.data.saving = true
  await sheet.preview()
  sheet.save()
  sheet.back()
  expect(previewImage).toHaveBeenCalledTimes(1)
  expect(sheet.triggerEvent).toHaveBeenCalledExactlyOnceWith('save')
  sheet.data.canRetryJpg = true
  sheet.data.ok = false
  sheet.retryJpg()
  sheet.data.saving = false
  sheet.retryJpg()
  expect(sheet.triggerEvent.mock.calls).toEqual([['save'], ['retryjpg']])
  const markup = readFileSync(new URL('../miniprogram/pages/export/index.wxml', import.meta.url), 'utf8')
  expect(markup).toContain('ok="{{result.ok}}"')
  expect(markup).toContain('saving="{{saving}}"')
})
