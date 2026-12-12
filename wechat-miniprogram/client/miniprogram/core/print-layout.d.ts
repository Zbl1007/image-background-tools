export interface PrintSheet {
  width: 1800
  height: 1200
  tiles: { x: number; y: number; width: number; height: number }[]
  lines: [number,number,number,number][]
}
export function planPrint(width: number, height: number): PrintSheet
