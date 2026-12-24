// Use the identical constrained templates and date rules on both sides.
export { validateReport, buildDefaults, planRefresh } from '../../../public/cove/reports/model.js'

import { ranges } from '../../../public/cove/reports/model.js'

// Inject the portfolio lane's performance function on the server. This avoids
// duplicating return and cash-flow rules or serving private projection code.
export function performanceViews(portfolio, performance, asOf = portfolio.asOf) {
  return Object.freeze(Object.fromEntries(ranges.map(range => [range, performance(portfolio, { range, asOf })])))
}
