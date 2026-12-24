export function element(tag, className, ...children) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}
export function button(text, click, className = '', pressed) {
  const node = element('button', className, text)
  node.type = 'button'
  node.onclick = click
  if (pressed !== undefined) node.setAttribute('aria-pressed', String(pressed))
  return node
}
export function container() {
  const sheet = element('link')
  sheet.rel = 'stylesheet'
  sheet.href = new URL('./reports.css', import.meta.url).href
  return element('section', 'cove-reports', sheet)
}
export const row = (...children) => element('div', 'cr-row', ...children.map(x => typeof x === 'string' ? element('span','',x) : x))
export const hint = (...children) => element('small', 'cr-hint', ...children)
export const heading = text => element('h2', '', text)

export function money(currency) {
  const formatter = new Intl.NumberFormat('en-SG', { style: 'currency', currency, currencyDisplay: 'code' })
  const digits = formatter.resolvedOptions().maximumFractionDigits
  // Supply an exact decimal string so large minor-unit amounts retain their last digit.
  return value => {
    if (value === null) return '—'
    const n = String(Math.abs(value)).padStart(digits + 1, '0')
    return formatter.format((value < 0 ? '-' : '') + (digits ? n.slice(0, -digits) + '.' + n.slice(-digits) : n))
  }
}
export function dateLabel(date) {
  return new Date(date).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
  })
}

export function svg(tag, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
  return node
}
