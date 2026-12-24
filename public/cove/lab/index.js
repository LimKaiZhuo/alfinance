import {study,studyPage} from './research.js'
import { scopedState } from '../reports/sources.js'
import { button, container, element, heading, hint, money, row, svg, dateLabel } from '../reports/ui.js'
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

function growth(inputs, format) {
  const steps = Array.from({length:inputs.months}, (_, i) => simulate({...inputs, months:i + 1}))
  const maximum = Math.max(steps.at(-1).valueMinor, steps.at(-1).depositsMinor)
  const plot = svg('svg', {viewBox:'0 0 600 160', preserveAspectRatio:'none', 'aria-hidden':true})
  for (const key of ['depositsMinor', 'valueMinor']) {
    const path = steps.map((s, i) => 'L' + (i + 1) * 600 / steps.length + ' ' + (160 - 160 * s[key] / maximum)).join('')
    plot.append(svg('path', {d:'M0 160' + path, class:key === 'valueMinor' ? 'cr-line' : 'cr-line cr-prior'}))
  }
  const scrub = element('input')
  scrub.type = 'range'
  scrub.min = '1'
  scrub.value = scrub.max = String(inputs.months)
  scrub.setAttribute('aria-label', 'Simulation month')
  const readout = element('div')
  scrub.oninput = event => {
    event?.stopPropagation()
    const current = steps[Number(scrub.value) - 1]
    const label = 'Month ' + scrub.value + ' · ' + format(current.valueMinor)
    readout.textContent = label + ' · Cash ' + format(current.depositsMinor)
    scrub.setAttribute('aria-valuetext', readout.textContent)
  }
  scrub.oninput()
  return element('div','cr-growth',plot,scrub,readout)
}

export function mountLab(root, context) {
  let state = scopedState(context.state), stopped = false
  const { ownerId, currency = 'SGD' } = state
  const page = container()
  root.replaceChildren(page)
  const intro = element('div', 'cr-intro', element('h1', '', 'Strategy Lab'), hint('Saved simulations · Hypothetical only'))
  page.append(intro)
  if (!currencies.has(currency) || !ownerId) {
    page.append(hint('An owner and currency are required.'))
    return () => page.remove()
  }
  const format = money(currency)
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits
  const form = element('form', 'cr-form cr-simulation')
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
  const saved = element('section', 'cr-saved')
  const status = element('div')
  status.setAttribute('role', 'status')
  const save = element('button', 'cr-primary', 'Save experiment')
  const assumptions = element('details', 'cr-note', element('summary', '', 'Assumptions'),
    hint('Starting balance is zero. Interest accrues at the annual rate divided by 12 before each month-end deposit. Fees, taxes and inflation are excluded.'))
  form.append(assumptions, save, status)
  const back = button('‹ Lab', () => {
    panel.hidden = false
    reader.hidden = true
    page.querySelector('.cr-study')?.remove()
    page.classList.remove('cr-reader')
    create.focus()
  }, 'cr-back')
  const reader = element('div', '', row(back, hint('Hypothetical · ' + currency)),
    element('h1', '', 'Monthly contributions'), result, form)
  reader.hidden = true
  function open(entry) {
    panel.hidden = true
    reader.hidden = false
    page.classList.add('cr-reader')
    amount.value = (entry.monthlyMinor / 10 ** digits).toFixed(digits)
    duration.value = String(entry.months)
    rate.value = String(entry.annualBps / 100)
    calculate()
    window.scrollTo(0, 0)
    back.focus({preventScroll:true})
  }
  const create = button('＋ New experiment', () => open({
    monthlyMinor:100 * 10 ** digits, months:12, annualBps:0
  }), 'cr-back')
  const panel = element('div', '', intro, saved, create)
  page.append(panel, reader)
  let inputs, saving = false, valid = false
  function calculate() {
    status.textContent = ''
    inputs = { currency, monthlyMinor: convert(amount.value, digits), months: convert(duration.value, 0),
      annualBps: convert(rate.value, 2) }
    try {
      const { valueMinor, depositsMinor, changeMinor } = simulate(inputs)
      result.replaceChildren(hint('Hypothetical ending balance'), element('div', 'cr-total', format(valueMinor)),
        row(element('span','','Cash at 0%'), element('strong','',format(depositsMinor))),
        row(element('span','','Gain vs cash'), element('strong','',format(changeMinor))), growth(inputs, format))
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
    saved.replaceChildren(heading('Experiments'))
    const experiments = Array.isArray(state.experiments) ? state.experiments : []
    for (const entry of experiments.slice(-100).reverse()) {
      if(entry?.ownerId===ownerId&&entry.currency===currency&&entry.kind==='study'){
        try{
          study(entry,state.asOf)
          const load=button('',()=>{
            panel.hidden=true
            page.classList.add('cr-reader')
            const close=button('‹ Lab',()=>{back.click();load.focus()},'cr-back')
            const details=studyPage(entry,close)
            details.classList.add('cr-study')
            page.append(details)
            window.scrollTo(0,0)
            close.focus()
          },'cr-card')
          load.append(element('span','cr-stamp'),element('div','cr-entry',element('strong','',entry.title),
           hint(entry.points.at(-1).date+' · vs '+entry.benchmark)),element('span','cr-arrow','›'))
          saved.append(load)
        }catch{ /* Invalid studies stay out of the reader. */ }
        continue
      }
      if (entry?.ownerId !== ownerId || entry.currency !== currency || entry.kind !== 'contributions' ||
          !day(entry.asOf) || !Number.isSafeInteger(entry.revision)) continue
      try {
        const { valueMinor } = simulate(entry)
        const load = button('', () => open(entry), 'cr-card')
        load.append(element('span', 'cr-stamp'), element('div', 'cr-entry',
          element('strong','',format(entry.monthlyMinor) + ' × ' + entry.months + ' months'),
          hint(dateLabel(entry.asOf) + ' · ' + entry.annualBps / 100 + '% per year')),
          element('strong','',format(valueMinor)),element('span','cr-arrow','›'))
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
