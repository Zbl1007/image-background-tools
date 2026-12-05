import { orientationTransform, orientedSize, type Orientation } from '../miniprogram/core/orientation'

const cases: { orientation: Orientation; swapped: boolean; matrix: number[] }[] = [
  { orientation: 'up', swapped: false, matrix: [1, 0, 0, 1, 0, 0] },
  { orientation: 'up-mirrored', swapped: false, matrix: [-1, 0, 0, 1, 4000, 0] },
  { orientation: 'down', swapped: false, matrix: [-1, 0, 0, -1, 4000, 3000] },
  { orientation: 'down-mirrored', swapped: false, matrix: [1, 0, 0, -1, 0, 3000] },
  { orientation: 'left-mirrored', swapped: true, matrix: [0, 1, 1, 0, 0, 0] },
  { orientation: 'right', swapped: true, matrix: [0, 1, -1, 0, 3000, 0] },
  { orientation: 'right-mirrored', swapped: true, matrix: [0, -1, -1, 0, 3000, 4000] },
  { orientation: 'left', swapped: true, matrix: [0, -1, 1, 0, 0, 4000] },
]

test.each(cases)('maps EXIF $orientation to the correct canvas geometry', ({ orientation, swapped, matrix }) => {
  expect(orientedSize(4000, 3000, orientation)).toEqual(swapped
    ? { width: 3000, height: 4000 }
    : { width: 4000, height: 3000 })
  expect(orientationTransform(orientation, 4000, 3000)).toEqual(matrix)
})
