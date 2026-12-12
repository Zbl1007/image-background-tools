export interface Size { width: number; height: number }
export interface Crop { top: number; bottom: number }
export type Piece = Size & Partial<Crop>
export interface Point { x: number; y: number }
export type Mask = Size & Point
export interface Segment { start: number; end: number; height: number }
export interface Strip extends Size {
  heights: number[]
  overflow: boolean
  suggestedWidth: number | null
  segments: Segment[]
}
interface Limits { maxWidth: number; maxHeight: number; maxPixels: number; maxGap: number; maxImages: number }
interface Sample extends Size { columns: number; rows: number; gray: Uint8Array; texture: Float32Array }
export interface PreviewPiece {
  imageTop: number
  imageHeight: number
  covers: (Size & { index: number; left: number; top: number })[]
}
export const MASK_COLOR: string
export function resetChangedSeams<T extends Crop & { id: string }>(previous: T[], next: T[]): T[]
export function measureStrip(items: Piece[], width: number, gap: number, limits: Limits): Strip
export function maskRect(source: Piece, start: Point, end: Point): Mask | null
export function projectMask(source: Piece, mask: Mask, width: number, height: number): Mask | null
export function previewPiece(source: Piece, masks: Mask[], width: number, height: number): PreviewPiece
export function sampleSize(source: Size): Size
export function captureRows(source: Size, rgba: ArrayLike<number>): Sample
export function findSeam(first: Sample, second: Sample): Crop | null
export function detectSeams<T extends Size>(
  images: T[], read: (image: T, index: number) => Promise<Sample | undefined>, isCurrent?: () => boolean,
): Promise<{ crops: Crop[]; matched: number } | null>
