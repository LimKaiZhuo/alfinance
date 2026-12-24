import {button, el, note, panel, row, list, svg, singleOwner} from './view.js'
import {mountInvest, brokerGaps, brokerRows} from '../invest/index.js'
import {mountMoney} from '../money/index.js'
import {moneyData} from '../money/model.js'

const sections = {
  home:['Home','M3 11 12 3 21 11M5 10V21H10V15H14V21H19V10'],
  money:['Money','M19 8V5Q19 3 17 4L5 7Q3 7 3 10V18Q3 20 5 20H21V8H4M21 12H16Q14 14 16 16H21'],
  invest:['Invest','M3 19H21M4 15 10 9 14 12 21 4M15 4H21V10'],
  reports:['Reports','M5 3H15L19 7V21H5ZM9 16H15M9 12H15M9 8H11'],
  lab:['Lab','M9 3H15M10 3V9L4 19Q3 21 6 21H18Q21 21 20 19L14 9V3M8 13Q10 15 12 13T16 13']
}
function icon(name) {
  const node = svg('svg',{viewBox:'0 0 24 24',width:22,height:22,fill:'none',stroke:'currentColor',
    'stroke-width':1.65,'stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':'true'})
  node.append(svg('path',{d:sections[name][1]}))
  return node
}
function home(root,ui) {
  const {state,go} = ui
  const {entries,unmatched,missing} = moneyData(state)
  const gaps = list(state.coverage?.gaps ?? state.ledger?.coverage?.gaps ?? state.coverage)
  const issues = new Set([...entries.filter(e => e.needsReview),...missing]).size
  const reports = list(state.reports?.items ?? state.reports)
  const brokers = brokerRows(state.portfolio)
  const dates = brokers.map(x=>x.date).filter(Boolean).sort()
  const portfolioGaps = brokerGaps(state.portfolio)
  const moneyCount = issues + gaps.length
  const count = moneyCount + portfolioGaps.length
  const hero = el('div','cv-hero',
    el('div','cv-kicker','Alfie Finance'),
    el('h1','',count ? count+' to check' : 'At a glance'),
    note(state.coverage?.asOf ? 'Through '+state.coverage.asOf : 'Your financial overview'))
  const quick = panel('Overview')
  function shortcut(key,description,badge) {
    const item = button(row(sections[key][0],badge,description),()=>go(key),'cv-link cv-shortcut')
    item.prepend(icon(key))
    item.append(el('span','cv-chevron','›'))
    quick.append(item)
  }
  shortcut('money',entries.length ? entries.length+' postings · all periods' : 'Statement matching',
    moneyCount ? moneyCount+' to check' : entries.length ? 'Review' : 'No entries')
  shortcut('invest',dates.length ? 'Latest · '+dates.at(-1) : 'Broker statements',
    portfolioGaps.length ? portfolioGaps.length+' to check' : brokers.length ? brokers.length+' on file' : 'No statements')
  shortcut('reports','Your analyses',reports.length ? reports.length+' reports' : 'Explore')
  const attention = panel('Needs attention')
  if (issues) attention.append(button(row('Statement exceptions',issues+' ›','Review all months'),()=>go('money',{reviewAll:true}),'cv-link'))
  if (unmatched.length) quick.append(button(row('Unlinked evidence',unmatched.length+' ›'),()=>go('money',{extras:true}),'cv-link'))
  if (gaps.length) attention.append(button(row('Coverage gaps',gaps.length+' ›'),()=>go('money',{extras:true}),'cv-link'))
  if (portfolioGaps.length) attention.append(button(row('Broker statements',portfolioGaps.length+' ›'),()=>go('invest',{gaps:true}),'cv-link'))
  root.replaceChildren(hero,el('div',count ? 'cv-grid' : 'cv-single',quick,count ? attention : null))
}

export function mountShell(root, context) {
  const href = new URL('./cove.css',import.meta.url).href
  if (![...document.styleSheets].some(s => s.href === href) && !document.querySelector('link[data-cove]')) {
    const css = el('link')
    css.rel = 'stylesheet'
    css.href = href
    css.dataset.cove = ''
    document.head.append(css)
  }
  const nav = el('nav','cv-nav')
  nav.setAttribute('aria-label','Finance')
  const main = el('div','cv-main')
  main.setAttribute('role','main')
  main.tabIndex = -1
  const status = el('div','cv-notice')
  status.setAttribute('role','status')
  const dialog = el('dialog','cv-sheet')
  const brand = button('Alfie Finance',()=>go('home'),'cv-brand')
  const wrapper = el('div','cove',el('div','cv-top',brand,nav),status,main,dialog)
  root.replaceChildren(wrapper)
  let state = context.state ?? {}, page = 'home', cleanup, previousFocus, disposed = false, generation = 0
  const mounts = {home,money:mountMoney,invest:mountInvest,
    reports:context.mountReports ?? context.mounts?.reports,lab:context.mountLab ?? context.mounts?.lab}
  function close() {
    if (!dialog.open) return
    dialog.close()
    dialog.removeAttribute('aria-label')
    dialog.replaceChildren()
    previousFocus?.focus()
    previousFocus = null
  }
  dialog.oncancel = event => {event.preventDefault();close()}
  function sheet(title,content) {
    if (!dialog.open) previousFocus = document.activeElement
    const done = button('Close',close)
    dialog.setAttribute('aria-label',title)
    dialog.replaceChildren(el('div','cv-between',el('h2','',title),done),content)
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = 0
    done.focus()
  }
  async function send(action,actions) {
    const current = generation
    if (!actions.isConnected || actions.getAttribute('aria-busy') === 'true') return
    actions.setAttribute('aria-busy','true')
    for (const item of actions.children) item.disabled = true
    try {
      const result = await context.dispatch(action)
      if (current !== generation || !actions.isConnected) return
      if (result === false || result?.ok === false) throw Error()
      close()
      status.textContent = 'Review submitted. Check the updated entry.'
    } catch {
      if (current === generation && actions.isConnected) {
        const message = note('Change unconfirmed. Refresh the ledger before trying again.')
        message.setAttribute('role','alert')
        actions.removeAttribute('aria-busy')
        actions.append(message)
      }
    }
  }
  function render(options = {}) {
    close()
    generation++
    status.textContent = ''
    if (typeof cleanup === 'function') cleanup()
    cleanup = null
    main.replaceChildren()
    for (const item of nav.children) {
      if (item.dataset.route === page) item.setAttribute('aria-current','page')
      else item.removeAttribute('aria-current')
    }
    wrapper.dataset.page = page
    if (!singleOwner(state)) {
      status.textContent = 'Owner mismatch. Reload the ledger.'
      return
    }
    const mount = mounts[page]
    const view = el('div','cv-view')
    main.append(view)
    if (mount) cleanup = mount(view,{...context,state,go,navigate:go,sheet,options,
      send:typeof context.dispatch === 'function' ? send : null})
    else view.append(el('h1','',sections[page][0]),note('This section is unavailable.'))
  }
  function go(route,options) {
    if (disposed || !Object.hasOwn(sections,route)) return
    page = route
    render(options)
    const target = options?.extras || options?.gaps ? main.querySelector('[data-focus]') : null
    if (target) {
      target.tabIndex = -1
      target.focus({preventScroll:true})
      target.scrollIntoView({block:'start'})
    } else if (!dialog.open) {
      main.focus({preventScroll:true})
      wrapper.scrollIntoView({block:'start'})
    }
    context.navigate?.(route,options)
  }
  for (const [name,[title]] of Object.entries(sections)) {
    const item = button(title,()=>go(name),'')
    item.prepend(icon(name))
    item.dataset.route = name
    nav.append(item)
  }
  function update(next = context.state) {
    if (disposed) return
    state = next ?? {}
    render()
  }
  render()
  const unsubscribe = context.subscribe?.(update)
  function destroy() {
    if (disposed) return
    disposed = true
    generation++
    close()
    if (typeof unsubscribe === 'function') unsubscribe()
    if (typeof cleanup === 'function') cleanup()
    wrapper.remove()
  }
  return Object.assign(destroy,{navigate:go,update,destroy})
}
