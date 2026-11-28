import { apiBase } from '../miniprogram/config/env'

test('develop points to local server', () => expect(apiBase('develop')).toBe('http://localhost:8000'))
test('release uses https', () => expect(apiBase('release').startsWith('https://')).toBe(true))
