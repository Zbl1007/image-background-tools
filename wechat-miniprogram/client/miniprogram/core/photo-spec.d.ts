export interface PhotoSpec {
  width: number
  height: number
  format: 'jpg' | 'png'
  color: string | null
  fit: 'contain' | 'cover'
  minKB: number | null
  limitKB: number | null
}

export const PHOTO_SPECS: readonly (PhotoSpec & { id: string; label: string })[]
export function parseRequirements(text: string):
  | { values: Partial<PhotoSpec>; warnings: string[]; blocked?: true; fromCode?: false }
  | { values: PhotoSpec; warnings: string[]; blocked?: false; fromCode: true }
export function validateKB(minKB: number | null, limitKB: number | null): string | null
export function checkBytes(bytes: number, minKB: number | null, limitKB: number | null): string | null
export function encodeSpec(spec: PhotoSpec): string
export function decodeSpec(code: unknown): PhotoSpec | null
export function describeSpec(spec: PhotoSpec): string
