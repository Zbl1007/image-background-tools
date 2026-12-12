import { download, request, upload } from './http'
export { getQuota } from './quota'

const filesPath = '/v1/pdf/files'
const jobsPath = '/v1/pdf/jobs'

export interface PdfFile {
  fileId: string
  encrypted: boolean
  pageCount: number | null
}

export interface PdfJobOptions {
  mode: 'pages' | 'long'
  format: 'png' | 'jpeg'
  dpi?: 150 | 200 | 300
  width?: number
  gap?: number
  pages?: string | null
}

export interface PdfImageInfo {
  width: number
  height: number
  bytes: number
}

export interface PdfPageInfo extends PdfImageInfo {
  page: number
}

export interface PdfJobStatus {
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired'
  position?: number
  done: number
  total: number
  pages: PdfPageInfo[]
  long?: PdfImageInfo
  error?: { code: string; message: string; [key: string]: unknown }
}

export function uploadPdf(filePath: string): Promise<PdfFile> {
  return upload(filesPath, filePath, 'file')
}

export function unlockPdf(fileId: string, password: string): Promise<{ pageCount: number }> {
  return request({ method: 'POST', path: `${filesPath}/${encodeURIComponent(fileId)}/unlock`, data: { password } })
}

export function createPdfJob(fileId: string, options: PdfJobOptions): Promise<{ jobId: string; position: number; total: number }> {
  return request({ method: 'POST', path: `${filesPath}/${encodeURIComponent(fileId)}/jobs`, data: options })
}

export function getPdfJob(jobId: string): Promise<PdfJobStatus> {
  return request({ method: 'GET', path: `${jobsPath}/${encodeURIComponent(jobId)}` })
}

export function downloadPdfSourceThumbnail(fileId: string, page: number): Promise<string> {
  return download(`${filesPath}/${encodeURIComponent(fileId)}/pages/${page}/thumbnail`)
}

export function cancelPdfJob(jobId: string): Promise<PdfJobStatus> {
  return request({ method: 'POST', path: `${jobsPath}/${encodeURIComponent(jobId)}/cancel` })
}

export function downloadPdfPage(jobId: string, page: number): Promise<string> {
  return download(`${jobsPath}/${encodeURIComponent(jobId)}/pages/${page}`)
}

export function downloadPdfLong(jobId: string): Promise<string> {
  return download(`${jobsPath}/${encodeURIComponent(jobId)}/long`)
}

export function downloadPdfThumbnail(jobId: string, page?: number): Promise<string> {
  const image = page === undefined ? 'long' : `pages/${page}`
  return download(`${jobsPath}/${encodeURIComponent(jobId)}/${image}/thumbnail`)
}

export function deletePdfJob(jobId: string): Promise<void> {
  return request({ method: 'DELETE', path: `${jobsPath}/${encodeURIComponent(jobId)}?purge=true` })
}

export function deletePdfFile(fileId: string): Promise<void> {
  return request({ method: 'DELETE', path: `${filesPath}/${encodeURIComponent(fileId)}` })
}
