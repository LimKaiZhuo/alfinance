import { button, dateLabel, element, heading, hint, row, svg } from './ui.js'
import { add } from './validation.js'

export function cumulative(points) {
  let sum = 0
  return points.map(p => {
    if (p.minor === null) throw new RangeError()
    sum = add(sum, p.minor)
    return { ...p, minor: sum }
  })
}

let gradientId = 0
const xFor = (start, end) => {
  const t = Date.parse(start), duration = Date.parse(end) - t
  return p => duration ? 6 + 588 * (Date.parse(p.date) - t) / duration : 300
}

// A gap interrupts both the line and its wash. A single mark is only a dot.
function trace(plot, points, x, y, prior = false) {
  const id = 'cr-wash-' + ++gradientId
  const wash = svg('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 })
  wash.append(svg('stop', { offset: 0, 'stop-color': '#1b977b', 'stop-opacity': .24 }),
    svg('stop', { offset: 1, 'stop-color': '#1b977b', 'stop-opacity': .005 }))
  if (!prior) plot.append(wash)
  let path = '', first, last, lastPoint
  function draw() {
    if (!path) return
    if (!prior) plot.append(svg('path', { d: path + 'V160H' + first + 'Z', fill: 'url(#' + id + ')' }))
    plot.append(svg('path', { d: path, class: prior ? 'cr-line cr-prior' : 'cr-line' }))
    if (first === last) plot.append(svg('circle', {
      cx: first, cy: y(lastPoint.minor), r: 4, class: prior ? 'cr-negative' : 'cr-positive'
    }))
    path = ''
  }
  for (const p of points) {
    if (p.minor === null) { draw(); continue }
    if (!path) first = x(p)
    last = x(p)
    lastPoint = p
    path += (path ? 'L' : 'M') + last + ' ' + y(p.minor)
  }
  draw()
}

export function preview(points, dates) {
  const values = points.map(p => p.minor).filter(Number.isSafeInteger)
  if (values.length < 2) return null
  const min = Math.min(...values), max = Math.max(...values)
  const plot = svg('svg', { viewBox: '0 0 600 160', preserveAspectRatio: 'none', 'aria-hidden': true, class: 'cr-preview' })
  trace(plot, points, xFor(dates.start, dates.end), n => max === min ? 80 : 150 - (n - min) / (max - min) * 140)
  return plot
}

function scale(values, format, exact) {
  const min = Math.min(...values), max = Math.max(...values)
  const interval = Math.max(1, (max - min) / 4)
  const unit = 10 ** Math.floor(Math.log10(interval))
  const step = Math.ceil(interval / unit) * unit
  const bottom = min === max ? min - step * 2 : Math.floor(min / step) * step
  const count = Math.max(4, Math.ceil((max - bottom) / step))
  const amounts = Array.from({length: count + 1}, (_, i) => bottom + (count - i) * step)
  const distinct = new Set(amounts.map(format)).size === amounts.length
  const ticks = amounts.map(n => element('span', '', distinct ? format(n) : exact(n)))
  const y = n => 160 - (n - bottom) * 160 / (count * step)
  return { ticks, y }
}

export function chart(points, dates, format, { label, prior = [], bars = false, tick = format } = {}) {
  const data = points.filter(p => p.minor !== null)
  if (!data.length) return hint('No observations in this period')
  const values = [...data, ...prior].map(p => p.minor).filter(Number.isSafeInteger)
  if (bars) values.push(0)
  const { y, ticks } = scale(values, tick, format)
  const x = xFor(dates.start, dates.end)
  const xPrior = xFor(dates.previousStart, dates.previousEnd)
  const plot = svg('svg', { viewBox: '0 0 600 160', preserveAspectRatio: 'none', 'aria-hidden': true })
  const marker = element('i', 'cr-marker')
  const readout = element('output', 'cr-tooltip')
  const graph = element('div', 'cr-plot', plot, marker, readout)
  graph.tabIndex = 0
  const attributes = {
    role: 'slider', 'aria-label': label + ' · Drag or use arrow keys',
    'aria-valuemin': 1, 'aria-valuemax': points.length
  }
  for (const [key, value] of Object.entries(attributes)) graph.setAttribute(key, value)
  ticks.forEach((_, i) => {
    plot.append(svg('path', { d: 'M0 ' + i * 160 / (ticks.length - 1) + 'h600', class: 'cr-gridline' }))
  })
  if (bars) {
    const width = Math.min(10, 440 / points.length)
    for (const p of data) plot.append(svg('rect', {
      x: x(p) - width / 2, width, y: Math.min(y(p.minor), y(0)),
      height: Math.abs(y(p.minor) - y(0)), rx: Math.min(2, width / 4),
      class: p.minor < 0 ? 'cr-negative' : 'cr-positive'
    }))
  } else trace(plot, points, x, y)
  if (prior.length) trace(plot, prior, xPrior, y, true)
  const cursor = svg('path', { class: 'cr-cursor' })
  plot.append(cursor)
  let index
  function show(i, inspect = true) {
    index = Math.min(points.length - 1, Math.max(i, 0))
    const p = points[index]
    const position = x(p) / 6 + '%'
    cursor.setAttribute('d', inspect ? 'M' + x(p) + ' 0v160' : '')
    marker.hidden = p.minor === null
    marker.style.left = position
    marker.style.top = y(p.minor ?? 0) / 1.6 + '%'
    const text = dateLabel(p.date) + ' · ' + (p.reason || format(p.minor))
    readout.hidden = !inspect
    readout.textContent = text
    readout.style.left = position
    readout.style.transform = 'translateX(-' + position + ')'
    graph.setAttribute('aria-valuenow', index + 1)
    graph.setAttribute('aria-valuetext', text)
  }
  const last = points.lastIndexOf(data.at(-1))
  show(last, false)
  graph.onblur = () => show(last, false)
  graph.onfocus = () => show(index)
  graph.onkeydown = event => {
    const positions = { Home: 0, End: points.length - 1, ArrowLeft: index - 1, ArrowDown: index - 1,
      ArrowRight: index + 1, ArrowUp: index + 1, PageDown: index - 7, PageUp: index + 7 }
    if (event.key === 'Escape') { show(last, false); return }
    if (!Object.hasOwn(positions, event.key)) return
    event.preventDefault()
    show(positions[event.key])
  }
  const locations = points.map(x)
  function scrub(event) {
    const box = graph.getBoundingClientRect()
    const position = 600 * (event.clientX - box.left) / box.width
    let nearest = 0
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(locations[i] - position) < Math.abs(locations[nearest] - position)) nearest = i
    }
    show(nearest)
  }
  graph.onpointerdown = event => {
    if (!event.isPrimary) return
    graph.setPointerCapture(event.pointerId)
    graph.focus({ preventScroll: true })
    scrub(event)
  }
  graph.onpointerleave = event => {
    if (event.pointerType === 'mouse' && document.activeElement !== graph) show(last, false)
  }
  graph.onpointermove = event => {
    if (event.isPrimary && (event.pointerType === 'mouse' || graph.hasPointerCapture(event.pointerId))) scrub(event)
  }
  const axis = element('div', 'cr-dates')
  const days = (Date.parse(dates.end) - Date.parse(dates.start)) / 86400000
  const count = days < 3 ? 1 : 3
  for (let n = 0; n <= count; n++) {
    const t = Date.parse(dates.start) + Math.round(n * days / count) * 86400000
    axis.append(element('span', '', new Date(t).toLocaleDateString('en-GB', {
      timeZone: 'UTC', month: 'short', ...(days > 180 ? {year:'2-digit'} : {day:'numeric'})
    })))
    if (!days) break
  }
  return element('div', 'cr-chart', graph, element('div', 'cr-axis', ...ticks), axis)
}

// A compact one-to-many flow. The same totals and controls remain available
// in the expandable list, including refunds and unresolved categories.
function flow(groups, total, format) {
  const bands = groups.slice(0, 5)
  if (groups.length > 5) {
    bands.push({ name: 'Remaining', sum: groups.slice(5).reduce((n, g) => n + g.sum, 0) })
  }
  const height = bands.length * 45
  const figure = svg('svg', { viewBox: '0 0 280 ' + height, class: 'cr-flow', 'aria-hidden': true })
  const colors = ['#147464', '#387182', '#b6593f', '#937236', '#74608e', '#798783']
  let start = height * .10
  bands.forEach(({ name, sum }, i) => {
    const size = sum / total * height * .8
    const center = start + size / 2
    const target = i * 45 + 22
    const width = Math.min(size, 36)
    const path = 'M6 ' + start + ' C72 ' + start + ' 53 ' + (target - width / 2) + ' 114 ' + (target - width / 2) +
      'v' + width + ' C53 ' + (target + width / 2) + ' 72 ' + (start + size) + ' 6 ' + (start + size) + 'Z'
    figure.append(svg('path', { d: path, fill: colors[i], opacity: .78 }))
    const title = svg('text', { x: 121, y: target - 2, fill: 'currentColor', 'font-size': 12 })
    title.textContent = name.length > 18 ? name.slice(0, 17) + '…' : name
    const value = svg('text', { x: 121, y: target + 13, fill: 'currentColor', 'font-size': 11 })
    value.textContent = format(sum) + ' · ' + Math.round(sum / total * 100) + '%'
    figure.append(title, value)
    start = center + size / 2
  })
  return figure
}

export function breakdown(entries, format, showFlow = false) {
  const section = element('section', 'cr-panel', heading('Categories'))
  const groups = new Map()
  for (const entry of entries) {
    if (!groups.has(entry.category)) groups.set(entry.category, { name: entry.category, sum: 0, entries: [] })
    const group = groups.get(entry.category)
    group.entries.push(entry)
    group.sum = entry.minor === null || group.sum === null ? null : group.sum + entry.minor
    if (group.sum !== null && !Number.isSafeInteger(group.sum)) throw new RangeError()
  }
  const sorted = [...groups.values()].sort((a, b) => b.sum - a.sum)
  if (!sorted.length) return element('section', 'cr-panel', hint('No posted spending in this period'))
  const positive = sorted.filter(g => g.sum > 0)
  const total = positive.reduce((sum, group) => sum + group.sum, 0)
  if (total > 0) section.append(hint('Share of positive category balances · Select a category for its entries'))
  if (showFlow && total > 0) section.append(flow(positive, total, format))
  for (const group of sorted) {
    const detail = element('details', 'cr-category')
    const share = group.sum > 0 ? group.sum / total : 0
    const bar = svg('svg', { viewBox: '0 0 100 4', preserveAspectRatio: 'none', 'aria-hidden': true })
    bar.append(svg('rect', { width: share * 100, height: 4, class: 'cr-positive' }))
    const summary = element('summary', '', row(element('strong', '', group.name),
      element('span', '', group.sum === null ? 'Unresolved' : format(group.sum))), bar)
    detail.append(summary)
    detail.ontoggle = () => {
      if (!detail.open || detail.childElementCount > 1) return
      let count = 0
      const more = button('Show more entries', append)
      function append() {
        for (const { row: item, minor } of group.entries.slice(count, count + 25)) {
          const merchant = String(item.merchant || item.description || 'No merchant recorded').slice(0, 100)
          detail.append(row(element('div', '', merchant, hint(item.date + ' · ' + item.id)),
            element('strong', '', minor === null ? item.reason || item.reasons?.at(-1) || 'Unresolved' : format(minor))))
        }
        count += 25
        if (count < group.entries.length) detail.append(more)
        else more.remove()
      }
      append()
    }
    section.append(detail)
  }
  return section
}
