export type Orientation = 'up' | 'up-mirrored' | 'down' | 'down-mirrored'
  | 'left-mirrored' | 'right' | 'right-mirrored' | 'left'

export function orientedSize(w: number, h: number, o: Orientation): { width: number; height: number } {
  switch (o) {
    case 'left-mirrored':
    case 'right':
    case 'right-mirrored':
    case 'left':
      return { width: h, height: w }
    default:
      return { width: w, height: h }
  }
}

export function orientationTransform(
  o: Orientation, w: number, h: number,
): [number, number, number, number, number, number] {
  switch (o) {
    case 'up': return [1, 0, 0, 1, 0, 0]
    case 'up-mirrored': return [-1, 0, 0, 1, w, 0]
    case 'down': return [-1, 0, 0, -1, w, h]
    case 'down-mirrored': return [1, 0, 0, -1, 0, h]
    case 'left-mirrored': return [0, 1, 1, 0, 0, 0]
    case 'right': return [0, 1, -1, 0, h, 0]
    case 'right-mirrored': return [0, -1, -1, 0, h, w]
    case 'left': return [0, -1, 1, 0, 0, w]
  }
}
