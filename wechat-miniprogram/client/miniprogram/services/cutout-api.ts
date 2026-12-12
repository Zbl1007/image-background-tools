import { download, request, upload } from './http'

const jobsPath = '/v1/cutout/jobs'

export interface CutoutStatus {
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired'
  position?: number
  mask?: { width: number; height: number; bytes: number; elapsedMs: number }
  error?: { code: string; message: string }
}

export async function submitCutout(filePath: string): Promise<{ jobId: string; position: number }> {
  const { jobId, position } = await upload<{ jobId: string; position: number }>(jobsPath, filePath, 'image')
  return { jobId, position }
}

export function getCutout(jobId: string): Promise<CutoutStatus> {
  return request({ method: 'GET', path: `${jobsPath}/${encodeURIComponent(jobId)}` })
}

export function downloadMask(jobId: string): Promise<string> {
  return download(`${jobsPath}/${encodeURIComponent(jobId)}/mask`)
}

export function deleteCutout(jobId: string): Promise<void> {
  return request({ method: 'DELETE', path: `${jobsPath}/${encodeURIComponent(jobId)}` })
}
