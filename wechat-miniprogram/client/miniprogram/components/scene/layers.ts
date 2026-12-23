export interface SceneLayer { src: string; motion: '' | 'drop' | 'feed' | 'eject'; order: number }

const layer = (file: string, motion: SceneLayer['motion'] = '', order = 0): SceneLayer => ({
  src: `/assets/scenes/${file}.svg`, motion, order,
})

// 每张插画由同一画布的几层 SVG 从下往上叠成，各层可以先后落位。
export const SCENES: Record<string, SceneLayer[]> = {
  stitch: [layer('stitch-a', 'drop'), layer('stitch-b', 'drop', 1), layer('stitch-c', 'drop', 2), layer('stitch-tape', 'drop', 4)],
  'pdf-pages': [
    layer('pdf-page-a', 'eject', 2), layer('pdf-page-c', 'eject', 3), layer('pdf-page-b', 'eject', 1),
    layer('pdf-sheet', 'feed'), layer('pdf-machine'),
  ],
  'pdf-long': [layer('pdf-roll', 'eject', 1), layer('pdf-sheet', 'feed'), layer('pdf-machine')],
  book: [layer('book-back'), layer('book-leaf-a', 'drop'), layer('book-leaf-b', 'drop', 1), layer('book-front')],
  portrait: [layer('portrait-print', 'drop')],
}
