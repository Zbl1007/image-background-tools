import { request } from './http'

interface Counter { used: number; limit: number }

export interface Quota {
  cutout: Counter
  pdfJobs: Counter
  pdfPages: Counter
  resetAt: string
}

export function getQuota(): Promise<Quota> {
  return request({ method: 'GET', path: '/v1/me/quota' })
}
