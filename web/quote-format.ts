// Round the decimal string directly to avoid floating-point errors at ties.
export function roundEstimateChange(value: string | null): string | null {
  const parts = value?.match(/^([+-]?)(\d+)(?:\.(\d+))?$/)
  if (!parts) return null

  const [, sign, whole, fraction = ''] = parts
  const hundredths = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2))
    + ((fraction[2] ?? '0') >= '5' ? 1n : 0n)
  const prefix = sign === '-' && hundredths !== 0n ? '-' : ''
  return `${prefix}${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')}`
}
