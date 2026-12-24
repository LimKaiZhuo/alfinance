import { financeRows, performanceView, scopedState } from './sources.js'
import { add, currencies, day, iso, label, requireValid, token } from './validation.js'
import { shopee } from './shopee.js'
export { day } from './validation.js'

// Shared by the Worker and browser. Report data selects trusted views only.
export const ranges = Object.freeze(['1W', '1M', '3M', '6M', 'YTD', '1Y', '5Y'])
const templates = new Map([
  ['spending', ['finance', 'Spending over time']],
  ['categories', ['finance', 'Where your money went']],
  ['value', ['investments', 'Portfolio value']],
  ['gain', ['investments', 'Investment gains']],
  ['shopee', ['finance', 'Shopee spending']],
  ['allocation', ['investments', 'Holdings & allocation']],
  ['signals', ['finance', 'Things to check']]
])
const fields = 'id ownerId revision version title kind scope cadence end range currency start category selection note'.split(' ')
export function validateReport(input, ownerId) {
  requireValid(input && Object.getPrototypeOf(input) === Object.prototype)
  const report = {}
  for (const key of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, key)
    requireValid(fields.includes(key) && field.enumerable && 'value' in field)
    report[key] = field.value
  }
  const { id, revision, version, title, kind, scope, cadence, end, range, currency } = report
  requireValid(token(id) && token(report.ownerId) && (ownerId === undefined || ownerId === report.ownerId))
  requireValid(Number.isSafeInteger(revision) && revision >= 0 && Number.isSafeInteger(version) && version > 0)
  requireValid(label(title, 96))
  if(kind==='trip'){
    if('note' in report)requireValid(label(report.note,140)&&!/(?:https?:|www\.|javascript:|data:)/i.test(report.note))
    const items=report.selection
    requireValid(scope==='finance'&&cadence==='adhoc'&&report.start&&Array.isArray(items)&&items.length>0&&items.length<=300)
    const seen=new Set()
    report.selection=Object.freeze(items.map(x=>{
      requireValid(x?.constructor===Object&&Object.keys(x).sort().join(',')==='category,id'&&
        token(x.id)&&!seen.has(x.id)&&label(x.category,64)&&!/(?:www\.|https?:|javascript:|data:)/i.test(x.category))
      seen.add(x.id)
      return Object.freeze({id:x.id,category:x.category})
    }))
  }else requireValid(!('note' in report)&&!('selection' in report)&&templates.has(kind)&&templates.get(kind)[0]===scope)
  requireValid(day(end) && ranges.includes(range) && currencies.has(currency))
  if (Object.hasOwn(report, 'category')) requireValid(['categories','spending'].includes(kind) && label(report.category, 80))
  if (Object.hasOwn(report, 'start')) requireValid(day(report.start) && report.start <= end &&
    Date.parse(end) - Date.parse(report.start) < 1827 * 86400000)
  if (cadence === 'monthly') {
    requireValid(id === monthlyId(kind, currency) && title === templates.get(kind)[1] &&
      range === '1M' && !report.start && !report.category)
  } else requireValid(cadence === 'adhoc' && !id.startsWith('monthly:'))
  return Object.freeze(report)
}

const monthlyId = (kind, currency) => 'monthly:' + kind + ':' + currency
export function buildDefaults(state, end = scopedState(state).asOf) {
  state = scopedState(state)
  const { ownerId, currency = 'SGD', sourceRevision = state.revision } = state
  return Object.freeze(Array.from(templates, ([kind, [scope, title]]) => validateReport({
    id: monthlyId(kind, currency), ownerId, title, kind, scope, end, currency,
    revision: sourceRevision, version: 1, range: '1M', cadence: 'monthly'
  })))
}

export function library(state) {
  const { reports = [], ownerId } = scopedState(state)
  requireValid(token(ownerId) && Array.isArray(reports) && reports.length <= 4096)
  const groups = new Map()
  for (const item of reports) {
    const report = validateReport(item, ownerId)
    if (!groups.has(report.id)) groups.set(report.id, [])
    groups.get(report.id).push(report)
  }
  for (const versions of groups.values()) {
    versions.sort((a, b) => b.version - a.version)
    for (let i = 1; i < versions.length; i++) {
      const older = versions[i], newer = versions[i - 1]
      requireValid(older.version < newer.version && older.revision <= newer.revision &&
        older.kind === newer.kind && older.currency === newer.currency &&
        (older.cadence !== 'monthly' || older.end <= newer.end))
    }
  }
  return groups
}

// The scheduler supplies the reporting date and authoritative source revision.
// Replaying the same input after appending the plan is a no-op.
export function planRefresh(state, end = state.asOf) {
  const groups = library(state)
  const next = []
  for (const report of buildDefaults(state, end)) {
    const last = groups.get(report.id)?.[0]
    if (!last) next.push(report)
    else if (report.end >= last.end && report.revision >= last.revision &&
      (report.end.slice(0, 7) > last.end.slice(0, 7) || (state.sourceRevision !== undefined && report.revision > last.revision))) {
      next.push(validateReport({ ...report, version: last.version + 1 }))
    }
  }
  requireValid((state.reports?.length ?? 0) + next.length <= 4096)
  return Object.freeze(next)
}

const offset = (date, days) => iso(Date.parse(date) + days * 86400000)
function shiftMonths(date, count) {
  const d = new Date(date)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - count + 1, 0))
  if (+d !== +last) target.setUTCDate(Math.min(target.getUTCDate(), d.getUTCDate()))
  return iso(target)
}

export function period(end, range, start) {
  requireValid(day(end) && ranges.includes(range))
  if (start) {
    requireValid(day(start) && start <= end)
    if(range==='1M'&&start.endsWith('-01')&&start.slice(0,7)===end.slice(0,7))
      return {start,end,previousStart:shiftMonths(start,1),previousEnd:shiftMonths(end,1)}
    if(range==='3M'&&start.endsWith('-01')&&shiftMonths(end,2).slice(0,7)===start.slice(0,7))
      return {start,end,previousStart:shiftMonths(start,3),previousEnd:shiftMonths(end,3)}
    return { start, end, previousStart: offset(start, (Date.parse(start) - Date.parse(end)) / 86400000 - 1),
      previousEnd: offset(start, -1) }
  }
  if (range === '1W') return { start:offset(end,-6),end,previousStart:offset(end,-13),previousEnd:offset(end,-7) }
  if (range === 'YTD') {
    const previousEnd = shiftMonths(end, 12)
    return { start: end.slice(0, 4) + '-01-01', end, previousStart: previousEnd.slice(0, 4) + '-01-01', previousEnd }
  }
  const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12, '5Y': 60 }[range]
  const previousEnd = shiftMonths(end, months)
  return { start: offset(previousEnd, 1), end, previousEnd, previousStart: offset(shiftMonths(end, months * 2), 1) }
}

function pointsFor(rows, report, start, end, coverage, seen) {
  const finance = report.scope === 'finance'
  const metric = finance ? 'spendMinor' : report.kind + 'Minor'
  const entries = [], byDay = new Map()
  let observed = null
  for (const row of rows) {
    requireValid(row && day(row.date) && currencies.has(row.currency) &&
      (row.ownerId === undefined || row.ownerId === report.ownerId))
    if (row.currency !== report.currency || row.date < start || row.date > end) continue
    requireValid(token(row.id) && !seen.has(row.id))
    seen.add(row.id)
    const amount = row[metric]
    const missing = row.reason || row.reasons?.at(-1)
    requireValid(Number.isSafeInteger(amount) || (amount === null && label(missing, 160)))
    function include(minor, category) {
      if (report.category && category !== report.category) return
      if (finance && minor === 0 && report.kind !== 'shopee') return
      const previous = byDay.get(row.date)
      requireValid(finance || !previous)
      const reason = previous?.reason || (minor === null ? missing : null)
      const value = reason ? null : add(previous?.minor ?? 0, minor)
      byDay.set(row.date, { date: row.date, minor: value, reason })
      if (finance) {
        entries.push({ row, category, minor })
        if (minor !== null) observed = add(observed ?? 0, minor)
      }
    }
    if (finance && row.items?.length) {
      requireValid(Array.isArray(row.items) && row.items.length <= 150)
      requireValid(row.items.reduce((sum, item) => add(sum, item.amountMinor), 0) === amount)
      for (const item of row.items) {
        requireValid(label(item.category, 80))
        include(item.amountMinor, item.category)
      }
    } else {
      const category = row.category ?? 'Unclassified'
      if (finance) requireValid(label(category, 80))
      include(amount, category)
    }
  }
  const complete = finance && coverage?.complete === true && coverage.currency === report.currency &&
    day(coverage.start) && day(coverage.end) && coverage.start <= start && coverage.end >= end
  const points = []
  for (let date = start; date <= end; date = offset(date, 1)) {
    const point = byDay.get(date)
    if (point || finance) {
      points.push(point ?? { date, minor: complete ? 0 : null, reason: complete ? null : 'No coverage' })
    }
    if (date === end) break
  }
  const last = points.at(-1)
  let minor = last?.minor ?? null, reason = last?.reason ?? null
  if (finance) {
    reason = !complete ? 'Incomplete coverage' : points.find(p => p.reason)?.reason ?? null
    minor = reason ? null : observed ?? 0
  } else if (!last) reason = 'No dated observation'
  return { points, entries, minor, reason, observed }
}

export function selectSource(state,report){
  const sources=[state,...(state.reportSources??[])].filter(s=>
    s.ownerId===report.ownerId&&(s.sourceRevision??s.revision)===report.revision)
  if(report.scope==='investments')return sources.find(s=>s.asOf===report.end)??sources[0]
  return sources[0]
}

export function project(state, input, range) {
  state = scopedState(state)
  requireValid(token(state.ownerId))
  const report = validateReport(input, state.ownerId)
  const dates = period(report.end, range ?? report.range, range ? undefined : report.start)
  const source = selectSource(state,report)
  if (!source) return { dates, reason: 'Original source revision unavailable' }
  if (['trip','allocation','signals'].includes(report.kind))return {dates,focus:report.kind}
  if (report.scope === 'investments') {
    requireValid(source.portfolio?.ownerId === undefined || source.portfolio.ownerId === report.ownerId)
    if (source.portfolio?.performance) return performanceView(source.portfolio, report, range ?? report.range)
  }
  const rows = report.scope === 'finance' ? financeRows(source) : source.portfolio?.history
  if (!Array.isArray(rows)) return { dates, reason: 'Awaiting verified data' }
  if (rows.some(row => row.date === null || row.currency === null)) {
    return { dates, reason: 'Missing posting date or currency' }
  }
  const purchases = report.kind === 'shopee' ? shopee(source, rows, report, dates) : null
  if (purchases?.reason) return { dates, reason: purchases.reason }
  const seen = new Set()
  const read = (start, end) => pointsFor(purchases?.rows ?? rows, report, start, end,
    purchases?.coverage(start, end) ?? source.coverage?.finance, seen)
  const current = read(dates.start, dates.end)
  const previous = read(dates.previousStart, dates.previousEnd)
  const delta = current.minor === null || previous.minor === null ? null : add(current.minor, -previous.minor)
  return { dates, current, previous, delta, purchases }
}
