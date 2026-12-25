import {focus} from './focus.js'
import { scopedState } from './sources.js'
import { purchaseSummary, purchaseDetails } from './shopee-view.js'
import { buildDefaults, library, project, ranges, selectSource, validateReport } from './model.js'
import { chart, breakdown, cumulative, preview } from './chart.js'
import { button, container, dateLabel, element, heading, hint, money, row } from './ui.js'

const sectionName = scope => scope === 'finance' ? 'Finance' : 'Investments'
const title = text => element('h1', '', text)
const versionText = r => dateLabel(r.end) + ' · v' + r.version
const periodText = (start, end) => (start.slice(0,7) === end.slice(0,7) ? Number(start.slice(-2)) :
  start.slice(0,4) === end.slice(0,4) ? dateLabel(start).slice(0,-5) : dateLabel(start)) + '–' + dateLabel(end)
const percent = bps => Number.isSafeInteger(bps) ? (bps > 0 ? '+' : '') + (bps / 100).toFixed(2) + '%' : '—'
const signed = (n, format) => (n > 0 ? '+' : '') + format(n ?? null)
const summary = (...items) => element('div', 'cr-summary', ...items.map(([label, value]) =>
  element('div', '', hint(label), element('strong', '', value))))
const disclosure = (label, ...content) => element('details', 'cr-note', element('summary', '', label), ...content)
const warning = text => element('div', 'cr-warning', String(text).replaceAll('-', ' '))

function chartTick(currency) {
  const units = new Intl.NumberFormat('en-SG', { style:'currency', currency }).resolvedOptions().maximumFractionDigits
  const compact = new Intl.NumberFormat('en-SG', { notation:'compact', maximumSignificantDigits:5 })
  return value => compact.format(value / 10 ** units)
}

function performanceSummary(perf, kind, format) {
  const p = perf.current
  return summary(['Opening', format(p.opening ?? null)], ['Net flows', signed(p.flows?.netExternal, format)],
    kind === 'gain' ? ['Closing value', format(p.closing ?? null)] : ['Gain', signed(p.gain, format)])
}

function method(perf, format) {
  const p = perf.current
  const notes = disclosure('Sources & return calculation',
    hint('Modified Dietz · Period gain divided by opening value plus time-weighted net deposits. External flows count at day-end.'),
    hint('Dividends and fees are already reflected in portfolio value.'))
  if (p.flows) {
    for (const item of ['contributions', 'withdrawals', 'dividends', 'fees']) {
      notes.append(row(item[0].toUpperCase() + item.slice(1), format(p.flows[item] ?? null)))
    }
  }
  if (p.flowsReason) notes.append(warning(p.flowsReason))
  for (const [label, ids] of [['Observations', p.series.flatMap(s => s.observationIds ?? [])],
    ['Cash flows', p.flowIds], ['Coverage', p.coverageIds]]) {
    if (ids?.length) notes.append(disclosure(label + ' · ' + ids.length, hint(ids.join(', '))))
  }
  return notes
}

export function mountReports(root, context) {
  let state = scopedState(context.state)
  let filter = context.options?.domain === 'investments' ? 'investments' : 'finance'
  let active, range, creating, stopped = false, daily = false, compare = true
  let initialKind = context.options?.kind
  const owner = state.ownerId
  let mounted, previousScroll = 0
  const requests = new Map()
  const saved=context.options?.restore
  if(saved){
    if(['all','finance','investments'].includes(saved.filter))filter=saved.filter
    if(saved.kind)initialKind=saved.kind
    if(saved.id){
      active=library(state).get(saved.id)?.find(r=>r.version===saved.version)
      if(active&&ranges.includes(saved.range))range=saved.range
    }
    previousScroll=Number(saved.scroll)||0
  }
  function remember(push=false){
    context.rememberReport?.({filter,id:active?.id,version:active?.version,range,scroll:previousScroll},push)
  }
  function open(report, drill=false) {
    const push=!!report&&(!active||drill)
    if(push&&!drill){
      if(!creating)previousScroll=window.scrollY
      remember()
    }
    active = report
    range = undefined
    creating = daily = false
    compare = true
    if (report && filter !== 'all') filter = report.scope
    remember(push)
    render()
    root.querySelector('h1')?.focus({preventScroll:true})
    window.scrollTo(0, report ? 0 : previousScroll)
  }

  function explore(page, defaults, groups) {
    const filters = element('div', 'cr-segments')
    for (const scope of ['all', 'finance', 'investments']) {
      filters.append(button(scope === 'all' ? 'All' : sectionName(scope), () => {
        filter = scope
        remember()
        render()
        root.querySelector('.cr-segments [aria-pressed=true]')?.focus({preventScroll:true})
      }, '', filter === scope))
    }
    page.append(row(title('Reports'), button('＋ New report', () => {
      previousScroll = window.scrollY
      creating = true
      render()
      root.querySelector('input')?.focus()
    }, 'cr-back')), filters)
    const visible = r => filter === 'all' || filter === r.scope
    const reports = [...groups.values()].map(v => v[0]).filter(visible)
    const saved = reports.filter(r => r.cadence === 'adhoc').sort((a, b) => b.end.localeCompare(a.end))
    const monthly = defaults.map(r => groups.get(r.id)?.[0] ?? r).filter(visible)
    for (const [label, items] of [['Monthly', monthly], ['Saved by request', saved]]) {
      const list = element('div', 'cr-list')
      for (const item of items) {
        const lead = items === monthly && item === monthly[0]
        const card = button('', () => open(item), lead ? 'cr-card cr-featured' : 'cr-card')
        let caption = (filter === 'all' ? sectionName(item.scope) + ' · ' : '') + versionText(item)
        let graphic
        if (lead) {
          try {
            const { current, dates, reason } = project(state, item)
            if (reason || current.reason) caption += ' · Partial'
            if (current && (!current.reason || item.scope !== 'finance')) graphic = preview(item.scope === 'finance' ?
              cumulative(current.points) : current.points, dates)
          } catch { caption += ' · Unavailable' }
        }
        if (!lead) {
          const symbol = element('i', 'cr-symbol cr-' + item.kind)
          symbol.setAttribute('aria-hidden', 'true')
          card.append(symbol)
        }
        card.append(element('div', 'cr-entry', element('strong', '', item.title), hint(caption)))
        if (graphic) card.append(graphic)
        card.append(element('span', 'cr-arrow', '›'))
        list.append(card)
      }
      page.append(row(heading(label), hint(items === monthly ? 'Auto-refresh' : 'Saved versions')),
        items.length ? list : hint('Save a custom report to revisit it here.'))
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
    category.maxLength = 80
    const categoryField = element('label', '', 'Category (optional, exact name)', category)
    type.onchange = () => { period.disabled = type.value==='allocation'; categoryField.hidden = !['categories', 'spending'].includes(type.value) }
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
    page.append(button('‹ Reports', () => open(null), 'cr-back'), title('New report'), form)
  }

  // Keep the exact historical source pinned. A response cannot replace a
  // newer selection, or populate a report belonging to a different owner.
  function awaitSource(page) {
    const { revision, end, scope } = active
    const source = selectSource(state, active)
    if (source && (scope !== 'investments' || source.portfolio?.performance?.['1M']?.current.end === end ||
        state.reportSources?.some(s => s === source && s.asOf === end))) return false
    if (!context.loadSource) return false
    const key = revision + ':' + end
    if (!requests.has(key)) {
      requests.set(key, 'pending')
      Promise.resolve().then(() => context.loadSource(revision, end)).then(result => {
        if (stopped || state.ownerId !== owner) return
        if (result?.ownerId !== owner || (result.sourceRevision ?? result.revision) !== revision ||
            result.asOf !== end) throw new TypeError()
        state = { ...state, reportSources: [...(state.reportSources ?? []), result] }
        requests.set(key, 'done')
      }).catch(() => requests.set(key, 'error')).finally(() => {
        if (!stopped && state.ownerId === owner && active?.revision === revision && active?.end === end) render()
      })
    }
    if (requests.get(key) === 'done') return false
    if (requests.get(key) === 'pending') page.append(hint('Loading saved sources…'))
    else page.append(warning('Could not load this saved version.'), button('Try again', () => {
      requests.delete(key)
      render()
    }))
    return true
  }

  function detail(page, groups) {
    const versions = groups.get(active.id) ?? [active]
    const actions = row(button('‹ Reports', () => open(null), 'cr-back'))
    if (versions.length > 1) {
      const history = element('select', 'cr-history')
      history.setAttribute('aria-label', 'Report version')
      for (const r of versions) history.append(new Option(versionText(r), r.version))
      history.value = active.version
      history.onchange = () => open(versions[history.selectedIndex])
      actions.append(history)
    } else actions.append(hint(versionText(active)))
    const finance = active.scope === 'finance'
    const portfolio = ['value', 'gain'].includes(active.kind)
    const headingRow = row(title(active.title))
    page.append(actions, headingRow)
    if (active.category) page.append(heading(active.category))
    if (awaitSource(page)) return
    const format = money(active.currency)
    const controls = element('div', 'cr-segments cr-ranges')
    const choices = active.start ? ['Saved', ...ranges] : ranges
    const source = selectSource(state, active)
    if (['allocation','signals','trip'].includes(active.kind)){
      if(!source)page.append(warning('Original sources unavailable'))
      else focus(page,source,active,project(state,active).dates)
      return
    }
    const available = portfolio && source?.portfolio?.performance
    const held=[]
    for (const choice of choices) {
      const currentRange = range ?? (active.start ? 'Saved' : active.range)
      const tab = button(choice, () => {
        range = choice === 'Saved' ? undefined : choice
        remember()
        render()
        root.querySelector('.cr-ranges [aria-pressed=true]')?.focus({ preventScroll: true })
      }, '', currentRange === choice)
      if(available&&choice!=='Saved'){
        const p=available[choice]?.current
        if(p?.end!==active.end||active.kind==='gain'&&p.gain===null||active.kind==='value'&&p.closing===null){
          tab.disabled=true
          const reason=!p?'No verified dates':p.opening===null&&active.kind==='gain'?'Missing opening value · '+p.start:
            p.closing===null?'Missing close · '+p.end:(p.reason||'Incomplete coverage').replaceAll('-',' ')
          tab.title=reason
          held.push(hint(choice+' · '+reason))
        }
      }
      controls.append(tab)
    }
    const { dates, current, previous, delta, reason, purchases } = project(state, active, range)
    if (reason) { page.append(warning(reason), controls); return }
    const perf = available?.[range ?? active.range]
    const panel = element('section', 'cr-panel cr-hero')
    const bars = finance && (daily || current.minor === null)
    const mode = element('div', 'cr-segments cr-mode')
    if (finance && current.minor !== null) {
      for (const name of ['Total', 'Daily']) mode.append(button(name, () => {
        daily = name === 'Daily'
        render()
        root.querySelector('.cr-mode [aria-pressed=true]')?.focus({preventScroll:true})
      }, '', name === (daily ? 'Daily' : 'Total')))
    } else if (portfolio && active.cadence === 'monthly') {
      const other = active.kind === 'gain' ? 'value' : 'gain'
      const sibling = [...groups.values()].flat().find(r => r.cadence === 'monthly' && r.kind === other &&
        r.end === active.end && r.revision === active.revision && r.currency === active.currency)
      if (sibling) for (const kind of ['gain','value']) mode.append(button(kind === 'gain' ? 'Gain' : 'Value', () => {
        if (kind !== active.kind) active = sibling
        remember()
        render()
        root.querySelector('.cr-mode [aria-pressed=true]')?.focus({preventScroll:true})
      }, '', kind === active.kind))
      if(sibling&&active.kind==='value'&&perf?.current.gain===null){
        const gain=mode.firstChild
        gain.disabled=true
        gain.title=perf.current.opening===null?'Missing opening value · '+perf.current.start:'Missing verified performance'
        held.push(hint('Gain · '+gain.title))
      }
    }
    if (mode.childElementCount) headingRow.append(mode)
    const metric = finance ? (bars ? 'Daily net spend' : 'Running total') :
      active.kind === 'gain' ? (perf ? 'Excludes flows' : 'Reported gain') : 'Includes flows'
    const value = current.minor ?? current.observed
    const amount = element('div', 'cr-total', active.kind === 'gain' ? signed(value, format) : format(value))
    const hero = element('div', 'cr-amount', amount)
    if (finance && delta !== null) hero.append(element('span', 'cr-badge' + (delta > 0 ? ' cr-up' : ''),
      signed(delta, format) + ' vs prior'))
    if (perf && Number.isSafeInteger(perf.current.returnBps)) hero.append(element('span', 'cr-badge',
      percent(perf.current.returnBps) + ' return'))
    panel.append(hero, row(hint(periodText(dates.start, dates.end)), hint(metric + ' · ' + active.currency)))
    if (current.reason) panel.append(warning((value !== null ? 'Known entries only · ' : 'Unavailable · ') + current.reason))
    if (perf && value!==null && !Number.isSafeInteger(perf.current.returnBps)) panel.append(warning('Return unavailable · ' +
      (perf.current.returnReason || 'Missing performance data')))
    if (!finance && current.points.length && current.points.at(-1).date !== dates.end) {
      panel.append(warning('Last observation · ' + dateLabel(current.points.at(-1).date)))
    }
    const points = finance && !bars ? cumulative(current.points) : current.points
    const comparable = previous.minor !== null && current.minor !== null
    const prior = compare && comparable ? (finance && !bars ? cumulative(previous.points) : previous.points) : []
    if(!perf||points.some(p=>p.minor!==null))panel.append(chart(points,dates,format,{label:metric,prior,bars,tick:chartTick(active.currency)}))
    panel.append(controls)
    if(held.length)panel.append(disclosure('Unavailable periods',...held))
    const comparison = button('', () => {
      compare = !compare
      render()
      root.querySelector('.cr-comparison')?.focus({preventScroll:true})
    }, 'cr-comparison', compare && comparable)
    comparison.disabled = !comparable
    comparison.append(element('span', '', periodText(dates.previousStart, dates.previousEnd)),
      element('strong', '', comparable ? format(previous.minor) + (Number.isSafeInteger(perf?.prior.returnBps) ?
        ' · ' + percent(perf.prior.returnBps) : '') : 'Comparison unavailable'))
    panel.append(comparison)
    if (perf) panel.append(performanceSummary(perf, active.kind, format))
    else if (finance && current.minor !== null) {
      const peak = current.points.reduce((a,b) => a.minor > b.minor ? a : b)
      const change = delta !== null && previous.minor > 0 ? percent(Math.round(delta / previous.minor * 10000)) : '—'
      panel.append(summary(['Daily avg.', format(Math.round(current.minor / current.points.length))],
        ['High · ' + dateLabel(peak.date).slice(0,-5), format(peak.minor)], ['Change', change]))
    }
    page.append(panel)
    if (purchases) page.append(purchaseSummary(purchases, format), purchaseDetails(purchases, format))
    else if (active.kind === 'categories') page.append(breakdown(current.entries, format, true))
    else if (finance) page.append(breakdown(current.entries, format))
    if (portfolio && active.cadence === 'monthly') {
      const holdings = [...groups.values()].flat().find(r => r.cadence === 'monthly' && r.kind === 'allocation' &&
        r.end === active.end && r.revision === active.revision && r.currency === active.currency)
      if (holdings) page.append(button('Holdings & targets ›', () => open(holdings, true), 'cr-back cr-holdings'))
    }
    if (perf) page.append(method(perf, format))
    page.append(disclosure('Coverage & comparison', hint(sectionName(active.scope) + ' · Source revision ' + active.revision),
      hint('Prior · ' + periodText(dates.previousStart, dates.previousEnd) + (previous.reason ? ' · ' + previous.reason : '')),
      hint('Overlays align by elapsed share of each period. Select a point for its exact date and amount.'),
      hint('Change vs prior · ' + signed(delta, format))))
  }

  function render() {
    if (stopped) return
    const page = container()
    try {
      if (state.ownerId !== owner) throw new TypeError()
      const groups = library(state)
      if (initialKind) {
        const requested = buildDefaults(state).find(r => r.kind === initialKind)
        initialKind = null
        if (requested) {
          active = groups.get(requested.id)?.[0] ?? requested
          filter = active.scope
        }
      }
      if (active || creating) page.classList.add('cr-reader')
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
  if(saved&&!active&&previousScroll)requestAnimationFrame(()=>{if(!stopped)window.scrollTo(0,previousScroll)})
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
