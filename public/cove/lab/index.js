import { scopedState } from '../reports/sources.js'
import { button, container, element, heading, hint, money, row } from '../reports/ui.js'
import { day } from '../reports/model.js'

const currencies = new Set(Intl.supportedValuesOf('currency'))
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max

// Month-end deposits. Interest is rounded once per month to the nearest minor unit.
export function simulate({ monthlyMinor, months, annualBps, currency }) {
  if (!integer(monthlyMinor, 1, 100000000) || !integer(months, 1, 240) ||
      !integer(annualBps, -5000, 2500) || !currencies.has(currency)) {
    throw new TypeError('Invalid scenario')
  }
  let valueMinor = 0
  for (let i = 0; i < months; i++) {
    const product = valueMinor * annualBps
    if (!Number.isSafeInteger(product)) throw new RangeError('Scenario exceeds supported precision')
    valueMinor += Math.sign(product) * Math.floor((Math.abs(product) + 60000) / 120000) + monthlyMinor
  }
  const depositsMinor = monthlyMinor * months
  return { currency, valueMinor, depositsMinor, changeMinor: valueMinor - depositsMinor }
}

function convert(text, digits) {
  const [whole, fraction = ''] = text.split('.')
  if (!/^-?\d{1,10}(?:\.\d+)?$/.test(text) || fraction.length > digits) return NaN
  return Number(whole + fraction.padEnd(digits, '0'))
}

export function mountLab(root, context) {
  let state = scopedState(context.state), stopped = false
  const { ownerId, currency = 'SGD' } = state
  const page = container()
  root.replaceChildren(page)
  page.append(element('h1', '', 'Strategy Lab'), hint('Hypothetical only · Separate from your ledger and holdings'))
  if (!currencies.has(currency) || !ownerId) {
    page.append(hint('An owner and currency are required.'))
    return () => page.remove()
  }
  const format = money(currency)
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
  const form = element('form', 'cr-panel cr-form', heading('Monthly contributions'))
  function field(label, value) {
    const input = element('input')
    input.type = 'text'
    input.inputMode = 'decimal'
    input.maxLength = 14
    input.value = value
    form.append(element('label', '', label, input))
    return input
  }
  const amount = field('Monthly amount (' + currency + ')', '100')
  const duration = field('Months (1–240)', '12')
  const rate = field('Assumed annual rate (−50% to 25%)', '0')
  const result = element('div', 'cr-result')
  result.setAttribute('aria-live', 'polite')
  const saved = element('section', 'cr-panel')
  const status = element('div')
  status.setAttribute('role', 'status')
  const save = element('button', 'cr-primary', 'Save experiment')
  form.append(result, hint('Starts at zero. The annual rate is divided by 12 and applied before each month-end deposit. Fees, taxes and inflation are excluded.'),
    save, status)
  page.append(element('div', 'cr-detail', form, saved))
  let inputs, saving = false, valid = false
  function calculate() {
    status.textContent = ''
    inputs = { currency, monthlyMinor: convert(amount.value, digits), months: convert(duration.value, 0),
      annualBps: convert(rate.value, 2) }
    try {
      const { valueMinor, depositsMinor, changeMinor } = simulate(inputs)
      result.replaceChildren(hint('Hypothetical ending balance'), element('div', 'cr-total', format(valueMinor)),
        row('Deposits', format(depositsMinor)), row('Change vs cash at 0%', format(changeMinor)))
      valid = true
      save.disabled = saving
    } catch {
      result.replaceChildren(hint('Check the amount, length and rate. Use a positive contribution and whole months.'))
      valid = false
      save.disabled = true
    }
  }
  function history() {
    if (stopped) return
    if (ownerId !== state.ownerId) {
      stopped = true
      page.remove()
      return
    }
    saved.replaceChildren(heading('Saved experiments'))
    const experiments = Array.isArray(state.experiments) ? state.experiments : []
    for (const entry of experiments.slice(-100).reverse()) {
      if (entry?.ownerId !== ownerId || entry.currency !== currency || entry.kind !== 'contributions' ||
          !day(entry.asOf) || !Number.isSafeInteger(entry.revision)) continue
      try {
        const { valueMinor } = simulate(entry)
        const load = button('', () => {
          amount.value = (entry.monthlyMinor / 10 ** digits).toFixed(digits)
          duration.value = String(entry.months)
          rate.value = String(entry.annualBps / 100)
          calculate()
          amount.focus()
        }, 'cr-card')
        load.append(element('div', '', format(entry.monthlyMinor) + ' × ' + entry.months + ' months',
          hint(entry.asOf + ' · ' + entry.annualBps / 100 + '%')), element('strong', '', format(valueMinor)))
        saved.append(load)
      } catch { /* Ignore invalid historical scenarios. */ }
    }
    if (saved.childElementCount === 1) saved.append(hint('Save a scenario to compare assumptions later.'))
  }
  form.oninput = calculate
  form.onsubmit = async event => {
    event.preventDefault()
    calculate()
    if (save.disabled || stopped) return
    saving = save.disabled = true
    try {
      if (!day(state.asOf) || !integer(state.revision, 0, Number.MAX_SAFE_INTEGER)) throw new Error()
      const experiment = Object.freeze({ ...inputs, ownerId, id: crypto.randomUUID(), kind: 'contributions',
        revision: state.revision, asOf: state.asOf })
      const response = await context.dispatch({ type: 'experiments/save', experiment })
      if (response === false || response?.ok === false) throw new Error()
      if (!stopped && !state.experiments?.some(x => x.id === experiment.id)) {
        state = { ...state, experiments: [...(state.experiments ?? []), experiment] }
        history()
      }
      status.textContent = 'Experiment saved.'
    } catch {
      status.textContent = 'Unable to save this experiment. Please try again.'
    } finally {
      saving = false
      save.disabled = !valid
    }
  }
  calculate()
  history()
  const unsubscribe = context.subscribe?.(next => {
    state = scopedState(next ?? context.state)
    history()
  })
  return () => {
    stopped = true
    unsubscribe?.()
    page.remove()
  }
}
