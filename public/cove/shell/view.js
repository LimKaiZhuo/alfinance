// Only trusted, local code supplies element names, classes and SVG geometry.
export function el(tag, cls = '', ...children) {
  const node = document.createElement(tag)
  node.className = cls
  node.append(...children.filter(x => x != null))
  return node
}
export function svg(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}
export function button(label, click, cls = 'cv-pill') {
  const node = el('button', cls, label)
  node.type = 'button'
  node.onclick = click
  return node
}
export function select(label, values, selected, onChange) {
  const node = el('select', 'cv-picker')
  node.setAttribute('aria-label', label)
  for (const [value, title] of values) node.add(new Option(title, value, false, value === selected))
  node.onchange = () => onChange(node.value)
  return node
}
export function segments(label, values, selected, onChange) {
  const group = el('div', 'cv-segments')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', label)
  for (const [value, title] of values) {
    const item = button(title, () => onChange(value), '')
    item.setAttribute('aria-pressed', String(value === selected))
    item.dataset.key = value
    group.append(item)
  }
  return group
}
export const note = text => el('p', 'cv-note', text)
export const row = (title, amount, detail) => el('div', 'cv-row',
  el('div', '', title, detail ? note(detail) : null), el('strong', '', amount))
export const panel = (title, ...content) => el('section', 'cv-card', el('h2', '', title), ...content)
export const list = value => Array.isArray(value) ? value : []
const currencies = new Set(Intl.supportedValuesOf('currency'))
export const currencyCode = value => currencies.has(value)
// ISO 4217 scale differs from the locale's usual price display (e.g. IDR).
const scales = new Map([
  ...'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'.split(' ').map(c=>[c,0]),
  ...'BHD IQD JOD KWD LYD OMR TND'.split(' ').map(c=>[c,3]),
  ['CLF',4],['UYW',4]
])
const formats = new Map()
export const isDay = date => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
  && new Date(date).toISOString().slice(0,10) === date
export function money(minor, currency) {
  if (!Number.isSafeInteger(minor) || !currencyCode(currency)) return '—'
  const digits = scales.get(currency) ?? 2
  if (!formats.has(currency)) formats.set(currency,new Intl.NumberFormat('en-SG', {style:'currency', currency,
    currencyDisplay:'code',minimumFractionDigits:digits,maximumFractionDigits:digits}))
  const format = formats.get(currency)
  const value = String(Math.abs(minor)).padStart(digits + 1, '0')
  // Supply a decimal string to Intl to avoid losing cents at the safe integer boundary.
  const decimal = digits ? value.slice(0, -digits) + '.' + value.slice(-digits) : value
  return format.format((minor < 0 ? '-' : '') + decimal)
}
export function pickerFocus(parent, name) {
  for (const item of parent.querySelectorAll('[data-key], select')) {
    if ((item.dataset.key ?? item.getAttribute('aria-label')) === name) {
      item.focus({preventScroll:true})
      return
    }
  }
}

// The host authenticates snapshots. Also reject accidentally combined owner
// scopes, including nested source references, before displaying a snapshot.
export function singleOwner(snapshot) {
  const seen = new WeakSet(), queue = [snapshot]
  let owner
  while (queue.length) {
    const item = queue.pop()
    if (!item || typeof item !== 'object' || seen.has(item)) continue
    seen.add(item)
    if (item.ownerId != null) {
      if (owner != null && owner !== item.ownerId) return false
      owner = item.ownerId
    }
    for (const value of Object.values(item)) if (value && typeof value === 'object') queue.push(value)
  }
  return true
}

export function dateText(date, fields = {day:'numeric',month:'short',year:'numeric'}) {
  return isDay(date) ? new Intl.DateTimeFormat('en-GB',{...fields,timeZone:'UTC'}).format(new Date(date)) : ''
}
export function chevron() {
  const icon = svg('svg',{viewBox:'0 0 24 24',width:16,height:16,fill:'none',stroke:'currentColor',
    'stroke-width':1.65,'stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':'true'})
  icon.append(svg('path',{d:'m9 5 7 7-7 7'}))
  return icon
}
