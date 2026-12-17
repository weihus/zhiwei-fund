const utf8 = new TextEncoder()
const decode = new TextDecoder('utf-8', { fatal: true })
export const MAX_BOX = 256 * 1024

export type Box = { v: 1; iv: string; ct: string }

export function encode64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

export function decode64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid base64url')
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
  if (encode64(bytes) !== value) throw new Error('Non-canonical base64url')
  return bytes
}

export function isKey(value: unknown, bytes = 32): value is string {
  if (typeof value !== 'string' || value.length !== Math.ceil(bytes * 4 / 3)) return false
  try { return decode64(value).length === bytes } catch { return false }
}

export function randomKey(bytes = 32): string {
  return encode64(crypto.getRandomValues(new Uint8Array(bytes)))
}

export async function digest(value: string): Promise<string> {
  return encode64(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8.encode(value))))
}

export async function mac(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', decode64(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return encode64(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8.encode(value))))
}

export function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function isBox(value: unknown, limit = MAX_BOX): value is Box {
  const box = object(value)
  if (box?.v !== 1 || !isKey(box.iv, 12) || typeof box.ct !== 'string' || box.ct.length > limit || box.ct.length < 22) return false
  try { return decode64(box.ct).length >= 16 } catch { return false }
}

export async function seal(secret: string, context: string, value: unknown): Promise<Box> {
  if (!isKey(secret)) throw new Error('Invalid AES key')
  const key = await crypto.subtle.importKey('raw', decode64(secret), 'AES-GCM', false, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(context) }, key,
    utf8.encode(JSON.stringify(value)))
  return { v: 1, iv: encode64(iv), ct: encode64(new Uint8Array(ct)) }
}

export async function open(secret: string, context: string, box: unknown): Promise<unknown> {
  if (!isKey(secret) || !isBox(box)) throw new Error('Invalid encrypted payload')
  const key = await crypto.subtle.importKey('raw', decode64(secret), 'AES-GCM', false, ['decrypt'])
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode64(box.iv), additionalData: utf8.encode(context) },
    key, decode64(box.ct))
  return JSON.parse(decode.decode(bytes)) as unknown
}

export const snapshotContext = (id: string, version: number) => `zhiwei:ledger:1:${id}:${version}`
export const pairContext = (id: string) => `zhiwei:pair:1:${id}`
export const backupContext = (id: string) => `zhiwei:backup:1:${id}`
