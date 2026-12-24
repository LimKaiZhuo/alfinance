import { converter, day, freeze, normalize, rounded, sum } from './model.mjs'
export { performance } from './performance.mjs'

function valuation(data, observation, convert) {
  const { currency, cash, nav, positions, date } = observation
  const published = convert(observation, nav, currency, data.currency)
  const brokerCash = convert(observation, cash, currency, data.currency)
  let fx = published.quote ?? brokerCash.quote
  const holdings = (positions ?? []).map(position => {
    if (position.date && position.date !== date) {
      return { position, brokerValue: null, brokerFX: null, value: null, reason: 'valuation-date-mismatch' }
    }
    const native = convert(observation, position.value, position.currency, currency)
    const reporting = convert(observation, native.value, currency, data.currency)
    fx ??= reporting.quote
    const reason = native.reason ?? reporting.reason
    return {
      position, brokerValue: native.value, brokerFX: native.quote,
      value: reason ? null : reporting.value, reason,
    }
  })
  let reason = positions == null ? 'missing-holdings'
    : published.reason ?? brokerCash.reason ?? holdings.find(h => h.reason)?.reason ?? null
  if (!reason && sum([cash, ...holdings.map(h => h.brokerValue)]) !== nav) {
    reason = 'nav-mismatch'
  }
  // Retain the published NAV even when independently rounded reporting
  // components prevent an exact breakdown. Never insert a balancing position.
  const components = reason ? null : sum([brokerCash.value, ...holdings.map(h => h.value)])
  return {
    observation, holdings, currency: data.currency, fx,
    cash: brokerCash.value, value: reason ? null : published.value, reason,
    breakdownReason: reason ?? (components !== published.value ? 'rounding-difference' : null),
  }
}

function coverage(data, account, valuations) {
  const latest = valuations.findLast(v => v.observation.accountId === account.id) ?? null
  const date = latest?.observation.date ?? null
  const ageDays = date ? day(data.asOf) - day(date) : null
  const stale = ageDays !== null && ageDays > data.staleAfterDays
  const reason = !latest ? 'missing-observation' : stale ? 'stale-observation'
    : date !== data.asOf ? 'missing-as-of' : latest.reason
  return { account, date, ageDays, stale, latest, reason }
}

function allocation({ main, asOf, currency }, accounts) {
  const unavailable = reason => ({ currency, total: null, rows: null, reason })
  if (main?.approved !== true) return unavailable('missing-approved-main')
  if (main.effectiveFrom > asOf || (main.effectiveTo && main.effectiveTo < asOf)) {
    return unavailable('inactive-main')
  }
  const scoped = accounts.filter(a => main.accountIds.includes(a.account.id))
  const reason = scoped.find(a => a.reason)?.reason ??
    scoped.find(a => a.latest.breakdownReason)?.latest.breakdownReason
  if (reason) return unavailable(reason)
  const total = sum(scoped.map(a => a.latest.value))
  if (!total) return unavailable('zero-nav')

  const amounts = new Map(main.targets.map(t => [t.asset, 0]))
  const add = (asset, amount) => amounts.set(asset, sum([amounts.get(asset), amount]))
  for (const { account, latest } of scoped) {
    add(main.cashAsset, latest.cash)
    for (const { position, value } of latest.holdings) {
      const mapping = main.mappings.find(m =>
        m.accountId === account.id && m.instrument === position.instrument)
      if (!mapping) return unavailable('unmapped-instrument')
      add(mapping.asset, value)
    }
  }
  const rows = main.targets.map(({ asset, weightBps }) => {
    const value = amounts.get(asset)
    const actualBps = rounded(BigInt(value) * 10000n, BigInt(total))
    return { asset, value, actualBps, targetBps: weightBps, driftBps: actualBps - weightBps }
  })
  return { currency, total, rows, reason: null }
}

export function projectPortfolio(input) {
  const data = normalize(input)
  const { asOf, currency, accounts } = data
  for (const key of ['observations', 'flows', 'fx']) {
    data[key] = data[key].filter(r => r.date <= asOf).sort((a, b) => a.date.localeCompare(b.date))
  }
  data.flowCoverage = data.flowCoverage.filter(r => r.start <= asOf)
  const convert = converter(data.fx)
  const valuations = data.observations.map(o => valuation(data, o, convert))
  const coverageRows = accounts.map(a => coverage(data, a, valuations))
  const reason = !accounts.length ? 'missing-accounts'
    : coverageRows.find(a => a.reason)?.reason ?? null
  const transactions = data.flows.map(flow => ({
    flow, ...convert(flow, flow.amount, flow.currency, currency),
  }))
  return freeze({
    ...data, valuations, coverage: coverageRows, transactions,
    total: reason ? null : sum(coverageRows.map(a => a.latest.value)),
    reason, allocation: allocation(data, coverageRows),
  })
}
