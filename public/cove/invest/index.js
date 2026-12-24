import {el, row, panel, note, money, list, currencyCode, select, pickerFocus, button} from '../shell/view.js'
import {trend} from './trend.js'

export function brokerGaps(portfolio) {
  if (Array.isArray(portfolio?.coverage)) return portfolio.coverage.filter(c=>c.reason).map(c=>({
    broker:c.account.broker, period:portfolio.asOf, reason:c.reason.replaceAll('-', ' '),
    nextStep:'Check the source statement and valuation for '+portfolio.asOf+'.'
  }))
  return list(portfolio?.missingStatements ?? portfolio?.gaps)
}
export function brokerRows(portfolio) {
  if (Array.isArray(portfolio?.coverage)) return portfolio.coverage.filter(c=>c.latest).map(c=>({
    ...c.latest.observation,broker:c.account.broker,
    status:[c.latest.observation.kind,c.reason?.replaceAll('-', ' ')].filter(Boolean).join(' · ')
  }))
  return list(portfolio?.brokers)
}
// The pinned snapshot uses source-precision decimal strings for observations.
// Never convert, round or aggregate them with minor units.
export function observation(record,key, currency = record.currency) {
  const minor = key+'Minor'
  if (Object.hasOwn(record,minor)) return money(record[minor],currency)
  const value = record[key]
  if (typeof value === 'string' && currencyCode(currency) && /^-?\d+(?:\.\d+)?$/.test(value))
    return currency+' '+value
  return money(value,currency)
}
function holdings(broker) {
  const body = el('div','cv-detail',note([broker.date,broker.status].filter(Boolean).join(' · ')),
    row('Portfolio value',observation(broker,'nav')),
    row('Cash',observation(broker,'cash')))
  for (const p of list(broker.positions)) body.append(row(p.instrument ?? p.symbol,
    observation(p,'value',Object.hasOwn(p,'currency') ? p.currency : broker.currency),p.units != null ? p.units+' units' : p.reason))
  if (!broker.positions?.length) body.append(note(broker.reason ||
    (broker.positions ? 'No positions.' : 'Holdings unavailable.')))
  if (broker.sourceRef) body.append(note('Source '+broker.sourceRef+' · Revision '+broker.revision))
  return body
}

export function mountInvest(root,ui) {
  const p = ui.state.portfolio ?? {}
  const history = list(p.history ?? p.series)
  const project = typeof ui.performance === 'function' && Array.isArray(p.valuations)
    ? range=>ui.performance(p,{range}) : p.performance ? range=>p.performance[range] : null
  const currencies = project ? [p.currency] : [...new Set(history.map(x => x.currency).filter(currencyCode))]
  const observations = brokerRows(p)
  let currency = currencies[0]
  function render(focus) {
    const bar = el('div','cv-between',el('h1','','Invest'))
    if (currencies.length > 1) bar.append(select('Chart currency',currencies.map(c=>[c,c]),currency,
      c => {currency=c;render('Chart currency')}))
    const chart = panel('Performance',currency ? trend(history,currency,p,project) :
      note(p.performanceReason || 'No verified performance history. Dated holdings alone cannot show gains.'))
    if (p.asOf) chart.append(row('Value · '+p.asOf, money(p.total,p.currency),p.reason?.replaceAll('-', ' ')))
    const brokers = panel('Broker statements')
    brokers.dataset.focus = 'gaps'
    for (const gap of brokerGaps(p)) {
      const who = typeof gap === 'string' ? gap : [gap.broker,gap.period].filter(Boolean).join(' · ')
      brokers.append(button(row(who,'Check',gap.reason),() => ui.sheet(who,
        note(gap.nextStep || 'Check the missing statement period and supply its broker PDF through the import workflow.')),'cv-link'))
    }
    for (const broker of observations) brokers.append(button(row(broker.broker,
      observation(broker,'nav'),[broker.date,broker.status ?? broker.reason].filter(Boolean).join(' · ')),
      () => ui.sheet(broker.broker,holdings(broker)),'cv-link'))
    if (!observations.length) brokers.append(note(p.reason || 'No dated broker statements.'))
    const side = el('div','cv-stack',brokers)
    const weights = list(p.allocation?.rows ?? p.allocation)
    if (weights.length) {
      const allocation = panel('Allocation')
      for (const item of weights) {
        const bps = Object.hasOwn(item,'actualBps') ? item.actualBps : item.weightBps
        const valid = Number.isInteger(bps) && bps >= 0 && bps <= 10000
        const name = item.asset ?? item.label ?? item.instrument ?? item.symbol
        const detail = Number.isInteger(item.targetBps) ? 'Target '+item.targetBps/100+'% · Drift '+item.driftBps/100+' pp' : item.reason
        allocation.append(row(name,valid ? (bps/100)+'%' : '—',detail))
        if (valid) {
          const meter = el('meter','')
          meter.max = 10000
          meter.value = bps
          meter.setAttribute('aria-label',name)
          allocation.append(meter)
        }
      }
      side.append(allocation)
    } else if (p.allocation?.reason) side.append(note('Allocation unavailable · '+p.allocation.reason.replaceAll('-', ' ')))
    else if (p.reason && observations.length) side.append(note(p.reason))
    root.replaceChildren(bar,el('div','cv-grid',chart,side))
    if (focus) pickerFocus(root,focus)
  }
  render()
}
