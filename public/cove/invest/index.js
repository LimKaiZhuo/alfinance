import {el, row, panel, note, money, list, currencyCode, dateText, isDay, chevron, button} from '../shell/view.js'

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

const readable = reason => reason?.replaceAll('-', ' ')
const valueFormat = new Intl.NumberFormat('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2})
const decimal = value => typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
function display(record,key,currency = record.currency) {
  if (!Object.hasOwn(record,key+'Minor') && decimal(record[key]) && currencyCode(currency)) {
    return currency+' '+valueFormat.format(record[key])
  }
  return observation(record,key,currency)
}
function holdings(broker) {
  const body = el('div','cv-detail',note([dateText(broker.date),broker.status || broker.kind].filter(Boolean).join(' · ')),
    row('Portfolio value',display(broker,'nav')),
    row('Cash',display(broker,'cash')))
  const source = el('details','cv-original',el('summary','','Source precision'))
  for (const key of ['Nav','Cash']) {
    const amount = broker['source'+key] ?? broker[key.toLowerCase()]
    if (decimal(amount)) source.append(row(key,amount))
  }
  for (const p of list(broker.positions)) {
    const currency = Object.hasOwn(p,'currency') ? p.currency : broker.currency
    const name = p.instrument ?? p.symbol
    const units = decimal(p.units) ? p.units.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'') : p.units
    const detail = [units != null ? units+' units' : null, p.date && p.date !== broker.date ? dateText(p.date) : null,
      readable(p.reason)].filter(Boolean).join(' · ')
    body.append(row(name,display(p,'value',currency),detail))
    if (decimal(p.sourceValue ?? p.value)) source.append(row(name,p.sourceValue ?? p.value,
      [currency,decimal(p.sourcePrice) ? 'Price '+p.sourcePrice : null].filter(Boolean).join(' · ')))
  }
  if (!broker.positions?.length) body.append(note(readable(broker.reason) ||
    (broker.positions ? 'No positions.' : 'Holdings unavailable.')))
  if (source.children.length > 1) body.append(source)
  if (broker.sourceRef) body.append(note('Source '+broker.sourceRef+
    (broker.revision != null ? ' · Revision '+broker.revision : '')))
  return body
}
function monthGrid(portfolio,ui) {
  const months = [2,1,0].map(offset => {
    const d = new Date(portfolio.asOf)
    d.setUTCDate(1)
    d.setUTCMonth(d.getUTCMonth()-offset)
    return d.toISOString().slice(0,10)
  })
  const history = el('div','cv-history',el('span'))
  const spansYears = months[0].slice(0,4) !== months.at(-1).slice(0,4)
  const format = spansYears ? {month:'short',year:'2-digit'} : {month:'short'}
  for (const month of months) history.append(el('small','',dateText(month,format)))
  let missing = 0
  for (const {account,latest,reason} of portfolio.coverage) {
    const {broker,id} = account
    history.append(el('span','',broker))
    for (const date of months) {
      const records = list(portfolio.observations).filter(o => o.accountId === id &&
        o.date.startsWith(date.slice(0,7)) && o.date <= portfolio.asOf)
      const mark = records.sort((a,b) => b.date.localeCompare(a.date))[0]
      const month = dateText(date,{month:'long',year:'numeric'})
      const status = mark ? mark.kind === 'statement' ? 'Statement' : 'Release' : 'No record'
      if (!mark) missing++
      const cell = button(!mark ? 'Missing' : mark.kind === 'statement' ? '✓' : 'Release',() => {
        const detail = mark ? holdings({...mark,broker,status:[status,
          mark.date === latest?.observation.date ? readable(reason) : null].filter(Boolean).join(' · ')})
          : note('No observation on file. Send Alfie the '+month+' '+broker+' statement if available.')
        ui.sheet(broker+' · '+month,detail)
      },!mark ? 'cv-gap' : 'cv-mark')
      cell.setAttribute('aria-label',broker+' · '+month+' · '+status)
      history.append(cell)
    }
  }
  return {history,missing,spansYears}
}
export function mountInvest(root,ui) {
  const p = ui.state.portfolio ?? {}
  const coverage = list(p.coverage)
  const date = isDay(p.asOf) ? p.asOf : null
  const observations = brokerRows(p)
  const gaps = brokerGaps(p)
  const current = date ? coverage.filter(c=> !c.reason && c.latest?.observation.date === date).length : 0
  const complete = current && current === coverage.length
  const title = complete ? current === 2 ? 'Both brokers current' : 'Records current'
    : gaps.length ? gaps.length === 1 ? 'One record to check' : gaps.length+' records to check'
    : observations.length ? 'Broker records' : 'No broker records'
  const month = dateText(date,{month:'long',year:'numeric'})
  const heading = el('div','cv-invest-title',el('div','cv-kicker',month ? month+'   /   Invest' : 'Invest'),el('h1','',title))
  const statements = el('section','',el('h2','','Broker statements'))
  const history = el('section','')
  history.dataset.focus = 'gaps'
  if (date && coverage.length) {
    statements.append(note(current+' of '+coverage.length+' current on '+dateText(date)))
  }
  for (const broker of observations) {
    const name = broker.broker || 'Broker'
    const logo = el('span','cv-logo'+(name === 'Tiger' ? ' cv-tiger' : ''),name === 'IBKR' ? 'IB' : name.slice(0,1))
    logo.setAttribute('aria-hidden','true')
    const desc = [broker.kind === 'release' ? 'Release' : null,readable(broker.reason)].filter(Boolean).join(' · ')
    const record = button(logo,() => ui.sheet(name,holdings(broker)),'cv-line')
    record.append(el('span','cv-copy',el('b','',name),desc ? el('small','',desc) : null),
      el('b','',dateText(broker.date) || 'Undated'),chevron())
    statements.append(record)
  }
  if (!observations.length) statements.append(note(readable(p.reason) || 'No dated records on file.'))
  if (date && coverage.length && Array.isArray(p.observations)) {
    const {history:grid,missing,spansYears} = monthGrid(p,ui)
    history.append(el('h2','',missing ? missing === 1 ? 'One history gap' : missing+' history gaps' : 'Recent history'),
      note('Latest record per month'+(spansYears ? '' : ' · '+date.slice(0,4))),grid)
  } else history.append(el('h2','','Coverage'),note(date ? 'As of '+dateText(date) : 'Monthly coverage unavailable.'))
  for (const gap of gaps) {
    const who = typeof gap === 'string' ? gap : gap.broker
    const detail = [gap.period,gap.reason].filter(Boolean).join(' · ')
    const item = button(el('span','cv-copy',el('b','',who),el('small','',detail)),() => ui.sheet(who,
      note(gap.nextStep || 'Send Alfie the missing broker statement.')),'cv-line')
    item.append(chevron())
    history.append(item)
  }
  const report = button('Investment reports',() => ui.go('reports',{domain:'investments'}),'cv-glass')
  report.append(chevron())
  root.replaceChildren(heading,el('div','cv-invest',statements,history),report)
}
