import { breakdown } from './chart.js'
import { button, dateLabel, element, heading, hint, row } from './ui.js'

const count = value => value === null ? '—' : String(value)

export function purchaseSummary({ selected: stats, unknown }, format) {
  const panel = element('section', 'cr-panel cr-orders', heading('Purchase activity'))
  if (!stats.complete) {
    panel.append(hint('Partial coverage · Figures reflect verified entries only.'))
    if (unknown) panel.append(hint(unknown + ' unresolved records through this report date.'))
  }
  panel.append(row('Gross charges', format(stats.grossMinor)), row('Matched refunds', format(stats.refundMinor)),
    row('Net spend', format(stats.netMinor)), row('Purchase transactions', count(stats.transactions)),
    row('Distinct known orders', count(stats.orders)), row('Average gross order', format(stats.averageMinor)))
  if (stats.averageReason) panel.append(hint(stats.averageReason +
    (stats.missingOrders ? ' on ' + stats.missingOrders + ' transactions' : '')))
  panel.append(hint('Refunds reduce the original purchase period. Wallet funding, receipts and instalment legs are excluded.'))
  return panel
}

export function purchaseDetails({ months, rows, selected }, format) {
  const yearly = element('section', 'cr-panel', heading('Monthly net spend'),
    hint('Same period a year earlier · * indicates partial coverage. A dash means no verified figure.'))
  const table = element('table', 'cr-months')
  const head = element('tr')
  for (const label of ['Period', 'Net', 'Year ago', 'Change']) head.append(element('th', '', label))
  table.append(element('thead', '', head))
  const body = element('tbody')
  const amount = x => format(x.netMinor) + (x.complete ? '' : '*')
  for (const { current, prior } of months) {
    const delta = current.complete && prior.complete ? current.netMinor - prior.netMinor : null
    body.append(element('tr', '', element('th', '', dateLabel(current.end)),
      element('td', '', amount(current)), element('td', '', amount(prior)), element('td', '', format(delta))))
  }
  table.append(body)
  yearly.append(table)
  const orders = rows.filter(r => r.date >= selected.start && r.date <= selected.end)
    .sort((a, b) => b.date.localeCompare(a.date))
  const details = element('section', 'cr-panel', heading('Verified purchases'))
  if (!orders.length) details.append(hint('No verified purchases in this period.'))
  let index = 0
  const more = button('Show more purchases', append)
  function append() {
    for (const { id, date, charge, spendMinor } of orders.slice(index, index + 20)) {
      const label = charge.orderId ? 'Order ' + charge.orderId : 'Order ID unknown'
      const entry = element('details', 'cr-category', element('summary', '',
        row(label, format(spendMinor)), hint(date + ' · ' + id)),
        row('Gross', format(charge.grossMinor)), hint('Evidence · ' + charge.fact.sourceRefs.join(', ')))
      for (const refund of charge.refunds) {
        entry.append(row('Refund · ' + refund.row.date, format(refund.row.amountMinor)), hint(refund.row.id))
      }
      if (!charge.items.length) entry.append(hint('No verified item breakdown.'))
      details.append(entry)
    }
    index += 20
    if (index < orders.length) details.append(more)
    else more.remove()
  }
  append()
  const items = orders.flatMap(({ charge }) => charge.items.map(item => ({
    category: item.category, minor: item.amountMinor, row: charge.row
  })))
  if (items.length) {
    const categories = breakdown(items, format)
    categories.querySelector('h2').textContent = 'Verified items · Gross charges'
    categories.prepend(hint('Only fully itemised purchases are included. Refunds are not allocated to items.'))
    details.append(categories)
  } else details.append(hint('No verified item categories available.'))
  return element('div', 'cr-detail', yearly, details)
}
