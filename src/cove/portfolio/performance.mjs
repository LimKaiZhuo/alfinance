import { check, day, freeze, integer, rounded, sum } from './model.mjs'

const isoDay = days => new Date(days * 86400000).toISOString().slice(0, 10)

function monthsBack(date, count) {
  const d = new Date(date)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - count + 1, 0))
  target.setUTCDate(Math.min(target.getUTCDate(), d.getUTCDate()))
  return target.toISOString().slice(0, 10)
}

// Closing marks. A flow booked on the opening date belongs to the prior period.
function intervals(range, end) {
  if (range === 'YTD') {
    const year = Number(end.slice(0, 4))
    return [[`${year - 1}-12-31`, end], [`${year - 2}-12-31`, monthsBack(end, 12)]]
  }
  const months = new Map([['1M', 1], ['3M', 3], ['6M', 6], ['1Y', 12], ['5Y', 60]])
  check(range === '1W' || months.has(range), 'range')
  const back = n => range === '1W' ? isoDay(day(end) - 7 * n) : monthsBack(end, n * months.get(range))
  return [[back(1), end], [back(2), back(1)]]
}

function marksFor(portfolio) {
  const byDate = new Map()
  for (const v of portfolio.valuations) {
    const { date } = v.observation
    if (!byDate.has(date)) byDate.set(date, [])
    byDate.get(date).push(v)
  }
  const marks = new Map()
  for (const [date, valuations] of byDate) {
    const reason = valuations.length !== portfolio.accounts.length ? 'missing-observation'
      : valuations.find(v => v.reason)?.reason ?? null
    const value = reason ? null : sum(valuations.map(v => v.value))
    marks.set(date, { date, value, reason, observationIds: valuations.map(v => v.observation.id) })
  }
  return marks
}

// Inclusive attestations may be adjacent or overlap. Even an empty flow list
// needs evidence of continuous coverage for each account.
function coveredThrough(portfolio, start, windows) {
  let through = day(portfolio.asOf)
  for (const account of portfolio.accounts) {
    let last = day(start)
    for (const w of windows) {
      if (w.accountId !== account.id) continue
      if (day(w.start) > last + 1) break
      last = Math.max(last, day(w.end))
    }
    through = Math.min(through, last)
  }
  return through
}

function period(p, marks, start, end, ratios) {
  const mark = date => marks.get(date) ?? {
    date, value: null, reason: p.accounts.length ? 'missing-observation' : 'missing-accounts',
    observationIds: [],
  }
  const opening = mark(start)
  const closing = mark(end)
  const windows = p.flowCoverage.filter(w => w.end > start && w.start <= end)
    .sort((a, b) => a.start.localeCompare(b.start))
  const through = coveredThrough(p, start, windows)
  const transactions = p.transactions.filter(({ flow }) => flow.date > start && flow.date <= end)
  const sums = { contribution: 0n, withdrawal: 0n, dividend: 0n, fee: 0n }
  let index = 0
  let flowError = null
  let weightedDates = 0n
  function point(mark) {
    const date = day(mark.date)
    while (index < transactions.length && transactions[index].flow.date <= mark.date) {
      const { flow, value, reason } = transactions[index++]
      flowError ??= reason
      if (reason) continue
      const amount = BigInt(value)
      sums[flow.type] += amount
      if (flow.type === 'contribution' || flow.type === 'withdrawal') {
        weightedDates += BigInt(day(flow.date)) * (flow.type === 'contribution' ? amount : -amount)
      }
    }
    const reason = opening.reason ?? mark.reason ?? flowError ??
      (date > through ? 'missing-flow-coverage' : null)
    const net = sums.contribution - sums.withdrawal
    return { ...mark, gain: reason ? null : integer(BigInt(mark.value) - BigInt(opening.value) - net), reason }
  }
  const series = [point(opening)]
  for (const [date, observation] of marks) {
    if (date > start && date < end) series.push(point(observation))
  }
  const last = point(closing)
  series.push(last)
  const { gain, reason } = last
  const flowsReason = !p.accounts.length ? 'missing-accounts'
    : flowError ?? (day(end) > through ? 'missing-flow-coverage' : null)
  const net = sums.contribution - sums.withdrawal
  const flows = flowsReason ? null : {
    contributions: integer(sums.contribution), withdrawals: integer(sums.withdrawal),
    dividends: integer(sums.dividend), fees: integer(sums.fee), netExternal: integer(net),
  }

  // Modified Dietz, end-of-day external flows. Keep capital in minor-unit
  // days until the final division. Income and fees are already in NAV.
  const days = BigInt(day(end) - day(start))
  const capitalDays = reason ? null :
    BigInt(opening.value) * days + BigInt(day(end)) * net - weightedDates
  const returnReason = reason ?? (capitalDays <= 0n ? 'nonpositive-capital' : null)
  ratios.push(returnReason ? null : [BigInt(gain) * days * 10000n, capitalDays])
  return {
    start, end, opening: opening.value, closing: closing.value, series,
    flowIds: transactions.map(t => t.flow.id), coverageIds: windows.map(w => w.id),
    flows, flowsReason, gain, reason,
    residualChange: reason ? null : integer(BigInt(gain) - sums.dividend + sums.fee),
    returnBps: returnReason ? null : rounded(BigInt(gain) * days * 10000n, capitalDays),
    returnReason,
  }
}

export function performance(portfolio, { range, asOf = portfolio.asOf } = {}) {
  check(day(asOf) <= day(portfolio.asOf), 'performance date')
  const marks = marksFor(portfolio)
  const ratios = []
  const [current, prior] = intervals(range, asOf).map(([start,end]) => period(portfolio, marks, start, end, ratios))
  // Compare the exact ratios. Subtracting two rounded labels can add a basis point.
  const [a,b] = ratios
  const reason = current.reason ?? prior.reason
  const returnReason = current.returnReason ?? prior.returnReason
  return freeze({
    ownerId: portfolio.ownerId, revision: portfolio.revision, currency: portfolio.currency,
    range, current, prior,
    comparison: {
      gainDelta: reason ? null : sum([current.gain, -prior.gain]), reason,
      returnDeltaBps: returnReason ? null : rounded(a[0]*b[1]-b[0]*a[1], a[1]*b[1]), returnReason,
    },
  })
}
