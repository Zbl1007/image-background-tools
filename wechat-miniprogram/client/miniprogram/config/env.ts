export function apiBase(envVersion: 'develop' | 'trial' | 'release'): string {
  return envVersion === 'develop' ? 'http://localhost:8000' : 'https://api.example.com'
}
