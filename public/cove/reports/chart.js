import { button, dateLabel, element, heading, hint, row, svg } from './ui.js'

export function chart(points, dates, format, finance) {
  const data = points.filter(p => p.minor !== null)
  if (!data.length) return hint(points[0]?.reason || 'No observations in this period')
  const values = data.map(p => p.minor)
  const minimum = finance ? Math.min(0, ...values) : Math.min(...values)
  const maximum = finance ? Math.max(0, ...values) : Math.max(...values)
  const start = Date.parse(dates.start), duration = Date.parse(dates.end) - start
  const x = p => duration ? 10 + 580 * (Date.parse(p.date) - start) / duration : 300
  const y = n => maximum === minimum ? 80 : 150 - (n - minimum) / (maximum - minimum) * 140
  const plot = svg('svg', { viewBox: '0 0 600 160', preserveAspectRatio: 'none', 'aria-hidden': true })
  const graph = element('div', 'cr-plot', plot)
  const readout = element('output', 'cr-tooltip')
  graph.tabIndex = 0
  const attributes = {
    role: 'slider', 'aria-label': finance ? 'Daily spending' : 'Dated portfolio observation',
    'aria-valuemin': 1, 'aria-valuemax': points.length
  }
  for (const [key, value] of Object.entries(attributes)) graph.setAttribute(key, value)
  for (const cy of [10, 45, 80, 115, 150]) {
    plot.append(svg('path', { d: 'M0 ' + cy + 'h600', class: 'cr-gridline' }))
  }
  if (finance) {
    const width = Math.min(15, 440 / points.length)
    for (const p of data) plot.append(svg('rect', {
      x: x(p) - width / 2, width, y: Math.min(y(p.minor), y(0)),
      height: Math.max(1, Math.abs(y(p.minor) - y(0))), rx: Math.min(2, width / 4),
      class: p.minor < 0 ? 'cr-negative' : 'cr-positive'
    }))
  } else {
    let path = '', command = 'M'
    for (const p of points) {
      if (p.minor === null) { command = 'M'; continue }
      path += command + x(p) + ' ' + y(p.minor)
      command = 'L'
      plot.append(svg('circle', { cx: x(p), cy: y(p.minor), r: 3, class: 'cr-positive' }))
    }
    plot.append(svg('path', { d: path, class: 'cr-line' }))
  }
  const cursor = svg('path', { class: 'cr-cursor' })
  const marker = svg('circle', { class: 'cr-marker', r: 6 })
  plot.append(cursor, marker)
  let index
  function show(i) {
    index = Math.min(points.length - 1, Math.max(i, 0))
    const p = points[index]
    cursor.setAttribute('d', 'M' + x(p) + ' 0v160')
    marker.setAttribute('visibility', p.minor === null ? 'hidden' : 'visible')
    marker.setAttribute('cx', x(p))
    marker.setAttribute('cy', y(p.minor ?? minimum))
    const label = dateLabel(p.date) + ' · ' + (p.reason || format(p.minor))
    readout.textContent = label
    graph.setAttribute('aria-valuenow', index + 1)
    graph.setAttribute('aria-valuetext', label)
  }
  show(points.lastIndexOf(data.at(-1)))
  graph.onkeydown = event => {
    const positions = { Home: 0, End: points.length - 1, ArrowLeft: index - 1, ArrowDown: index - 1,
      ArrowRight: index + 1, ArrowUp: index + 1, PageDown: index - 7, PageUp: index + 7 }
    if (!Object.hasOwn(positions, event.key)) return
    event.preventDefault()
    show(positions[event.key])
  }
  function scrub(event) {
    const box = graph.getBoundingClientRect()
    const position = 600 * (event.clientX - box.left) / box.width
    let nearest = 0
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(x(points[i]) - position) < Math.abs(x(points[nearest]) - position)) nearest = i
    }
    show(nearest)
  }
  graph.onpointerdown = event => {
    if (!event.isPrimary) return
    graph.setPointerCapture(event.pointerId)
    graph.focus({ preventScroll: true })
    scrub(event)
  }
  graph.onpointermove = event => {
    if (event.isPrimary && (event.pointerType === 'mouse' || graph.hasPointerCapture(event.pointerId))) scrub(event)
  }
  return element('div', 'cr-chart', readout, graph,
    row(hint(dateLabel(dates.start)), hint(dateLabel(dates.end))),
    hint((finance ? 'Daily net spend' : 'Reported observations') + ' · Drag or use arrow keys'))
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
