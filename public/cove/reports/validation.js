export const token = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(x)
export const label = (x, max) => typeof x === 'string' && x.length <= max && x.trim() === x && x.length &&
  !/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(x)
export const currencies = new Set(Intl.supportedValuesOf('currency'))
export const iso = x => new Date(x).toISOString().slice(0, 10)
export const day = x => typeof x === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(x) &&
  Number.isFinite(Date.parse(x)) && iso(x) === x
export function requireValid(value) {
  if (!value) throw new TypeError('Invalid report data')
}

export function add(a, b) {
  requireValid(Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(a + b))
  return a + b
}
