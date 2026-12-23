export const MAX_PDF_IMAGES: number
export type PdfPaper = 'portrait' | 'landscape' | 'image'
export interface PdfImage { width: number; height: number; rotation: number }
export interface PdfPageLayout {
  imageWidth: number
  imageHeight: number
  pixelWidth: number
  pixelHeight: number
  paperWidth: number
  paperHeight: number
  drawWidth: number
  drawHeight: number
  drawX: number
  drawY: number
}
export function formatPdfRange(pages: Iterable<number>): string
export function rotationMatrix(width: number, height: number, rotation: number): [number, number, number, number, number, number]
export function pdfPageLayout(width: number, height: number, paper: PdfPaper, rotation: number): PdfPageLayout
export function composePdf<T extends PdfImage>(
  images: T[], paper: PdfPaper, encode: (item: T, plan: PdfPageLayout, index: number) => Promise<Uint8Array>,
): Promise<Uint8Array<ArrayBuffer>>
