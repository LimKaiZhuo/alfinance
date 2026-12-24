import { scopedState } from '../reports/sources.js'
import { purchaseSummary, purchaseDetails } from './shopee-view.js'
import { buildDefaults, library, project, ranges, validateReport } from './model.js'
import { chart, breakdown } from './chart.js'
import { button, container, dateLabel, element, heading, hint, money, row } from './ui.js'

const sectionName = scope => scope === 'finance' ? 'Finance' : 'Investments'
const title = text => element('h1', '', text)
const versionText = r => dateLabel(r.end) + ' · v' + r.version
const kicker = text => element('div', 'cr-kicker', text)

export function mountReports(root, context) {
  let state = scopedState(context.state)
  let filter = 'all', active, range, creating, stopped = false
  const owner = state.ownerId
  let mounted
  function open(report) {
    active = report
    range = undefined
    creating = false
    render()
    root.querySelector('h1')?.focus()
  }

  function explore(page, defaults, groups) {
    const filters = element('div', 'cr-segments')
    for (const scope of ['all', 'finance', 'investments']) {
      filters.append(button(scope === 'all' ? 'All' : sectionName(scope), () => {
        filter = scope
        render()
        root.querySelector('.cr-segments [aria-pressed=true]')?.focus()
      }, '', filter === scope))
    }
    page.append(row(title('Reports'), button('＋ New report', () => {
      creating = true
      render()
      root.querySelector('input')?.focus()
    }, 'cr-primary')), filters)
    const visible = r => filter === 'all' || filter === r.scope
    const reports = [...groups.values()].map(v => v[0]).filter(visible)
    const saved = reports.filter(r => r.cadence === 'adhoc').sort((a, b) => b.end.localeCompare(a.end))
    const monthly = defaults.map(r => groups.get(r.id)?.[0] ?? r).filter(visible)
    for (const [label, items] of [['Monthly reports', monthly], ['Saved reports', saved]]) {
      const list = element('div', 'cr-list')
      for (const item of items) {
        const card = button('', () => open(item), 'cr-card')
        card.append(element('div', '', kicker(sectionName(item.scope)),
          element('strong', '', item.title), hint(versionText(item))), element('span', 'cr-arrow', '›'))
        list.append(card)
      }
      page.append(heading(label), items.length ? list : hint('Save a custom report to revisit it here.'))
    }
  }

  function create(page, defaults) {
    const form = element('form', 'cr-panel cr-form')
    const name = element('input')
    name.maxLength = 96
    name.required = true
    const type = element('select')
    for (const report of defaults) type.append(new Option(report.title, report.kind))
    if (filter === 'investments') type.value = 'value'
    const period = element('select')
    for (const choice of ranges) period.append(new Option(choice, choice))
    period.value = '1M'
    const end = element('input')
    end.type = 'date'
    end.max = end.value = defaults[0].end
    end.required = true
    const category = element('input')
    category.maxLength = 64
    const categoryField = element('label', '', 'Category (optional, exact name)', category)
    type.onchange = () => { categoryField.hidden = !['categories', 'spending'].includes(type.value) }
    type.onchange()
    const save = element('button', 'cr-primary', 'Save report')
    const status = element('div')
    status.setAttribute('role', 'status')
    form.append(element('label', '', 'Report title', name), element('label', '', 'Analysis', type),
      row(element('label', '', 'Range', period), element('label', '', 'Ending on', end)), categoryField,
      hint('Saved reports keep their original source revision.'), save, status)
    form.onsubmit = async event => {
      event.preventDefault()
      if (save.disabled) return
      const base = defaults.find(r => r.kind === type.value)
      let report
      try {
        report = validateReport({
          ...base, id: crypto.randomUUID(), title: name.value.trim(), cadence: 'adhoc',
          range: period.value, end: end.value,
          ...(!categoryField.hidden && category.value.trim() ? { category: category.value.trim() } : {})
        }, owner)
      } catch {
        status.textContent = 'Check the title, category and dates.'
        return
      }
      save.disabled = true
      try {
        const result = await context.dispatch({ type: 'reports/save', report })
        if (result === false || result?.ok === false) throw new Error()
        if (!stopped && creating && root.contains(form) && state.ownerId === owner) {
          if (!library(state).has(report.id)) {
            state = { ...state, reports: [...(state.reports ?? []), report] }
          }
          open(report)
        }
      } catch {
        status.textContent = 'Unable to save this report. Please try again.'
        save.disabled = false
      }
    }
    page.append(button('‹ Reports', () => open(null)), title('New report'), form)
  }

  function detail(page, groups) {
    const versions = groups.get(active.id) ?? [active]
    const actions = row(button('‹ Reports', () => open(null)))
    if (versions.length > 1) {
      const history = element('select')
      history.setAttribute('aria-label', 'Report version')
      for (const r of versions) history.append(new Option((r === versions[0] ? 'Latest · ' : '') + versionText(r), r.version))
      history.value = active.version
      history.onchange = () => open(versions[history.selectedIndex])
      actions.append(history)
    }
    page.append(actions, kicker(sectionName(active.scope) + (active.cadence === 'monthly' ? ' · Monthly' : ' · Saved')),
      title(active.title), hint(versionText(active) + ' · Source revision ' + active.revision))
    if (active.category) page.append(heading(active.category))
    const format = money(active.currency)
    const finance = active.scope === 'finance'
    const { dates, current, previous, delta, reason, purchases } = project(state, active, range)
    if (reason) { page.append(hint(reason)); return }
    const panel = element('section', 'cr-panel')
    const controls = element('div', 'cr-segments cr-ranges')
    const choices = active.start ? ['Saved', ...ranges] : ranges
    for (const choice of choices) {
      const currentRange = range ?? (active.start ? 'Saved' : active.range)
      controls.append(button(choice, () => {
        range = choice === 'Saved' ? undefined : choice
        render()
        root.querySelector('.cr-ranges [aria-pressed=true]')?.focus({ preventScroll: true })
      }, '', currentRange === choice))
    }
    const metric = finance ? 'Net spending' : active.kind === 'gain' ? 'Reported gain' : 'Portfolio value'
    const last = current.points.at(-1)
    panel.append(controls, hint(metric + (!finance && last ? ' as of ' + dateLabel(last.date) : '')),
      element('div', 'cr-total', format(current.minor)))
    if (current.reason) panel.append(hint(current.reason + (current.observed !== null ?
      ' · Known entries total ' + format(current.observed) : '')))
    const comparison = delta === null ? 'Comparison unavailable' : (delta > 0 ? '+' : '') + format(delta)
    const prior = !finance && previous.points.length ? dateLabel(previous.points.at(-1).date) :
      dateLabel(dates.previousStart) + ' – ' + dateLabel(dates.previousEnd)
    panel.append(hint(comparison + ' vs ' + prior + (previous.reason ? ' · ' + previous.reason : '')),
      chart(current.points, dates, format, finance))
    if (!finance) panel.append(hint(active.kind === 'gain' ?
      'Gains come from reported figures. The comparison is the change in those figures.' :
      'Changes in value can include deposits and withdrawals. See Investment gains for reported gains.'))
    const layout = element('div', 'cr-detail', panel)
    if (purchases) layout.append(purchaseSummary(purchases, format))
    else if (active.kind === 'categories') layout.prepend(breakdown(current.entries, format, true))
    else if (finance) layout.append(breakdown(current.entries, format))
    page.append(layout)
    if (purchases) page.append(purchaseDetails(purchases, format))
  }

  function render() {
    if (stopped) return
    const page = container()
    try {
      if (state.ownerId !== owner) throw new TypeError()
      const groups = library(state)
      if (active) detail(page, groups)
      else {
        const defaults = buildDefaults(state)
        if (creating) create(page, defaults)
        else explore(page, defaults, groups)
      }
    } catch {
      page.append(title('Reports unavailable'), hint('Check the source revision and reporting data.'))
      if (active || creating) page.append(button('‹ Reports', () => open(null)))
    }
    const h1 = page.querySelector('h1')
    if (h1) h1.tabIndex = -1
    mounted = page
    root.replaceChildren(page)
  }

  render()
  const unsubscribe = context.subscribe?.(next => {
    state = scopedState(next ?? context.state)
    if (!creating || state.ownerId !== owner) render()
  })
  return () => {
    if (stopped) return
    stopped = true
    unsubscribe?.()
    mounted?.remove()
  }
}
