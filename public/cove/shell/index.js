import {button, el, note, list, svg, singleOwner, dateText, chevron, money} from './view.js'
import {mountInvest, brokerGaps, brokerRows} from '../invest/index.js'
import {mountMoney} from '../money/index.js'
import {project} from '../reports/model.js'
import {moneyData} from '../money/model.js'

const sections = {
  home:['Home','M3 10 12 3l9 7v10h-6v-7H9v7H3Z'],
  money:['Money','M2 9 12 3l10 6ZM5 12v6M12 12v6M19 12v6M2 21h20'],
  invest:['Invest','M3 4v16h18M6 14l4-5 4 3 7-8'],
  reports:['Reports','M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM8 8h8m-8 4h8m-8 4h4'],
  lab:['Lab','M8 3h8M10 3v6L4 19a1.4 1.4 0 0 0 1.2 2h13.6A1.4 1.4 0 0 0 20 19L14 9V3M8 13c3 3 5-2 9 1']
}
function icon(name) {
  const node = svg('svg',{viewBox:'0 0 24 24',width:21,height:21,fill:'none',stroke:'currentColor',
    'stroke-width':1.65,'stroke-linejoin':'round','stroke-linecap':'round','aria-hidden':'true'})
  node.append(svg('path',{d:name === 'import' ? 'M12 16V3M6 9l6-6 6 6M4 14v6h16v-6' : sections[name][1]}))
  return node
}
function home(root,ui) {
  const {state,go} = ui
  const {entries,unmatched,missing,warning} = moneyData(state)
  const gaps = list(state.coverage?.gaps ?? state.ledger?.coverage?.gaps ?? state.coverage)
  const flagged = new Set([...entries.filter(e => e.needsReview),...missing])
  const issues = flagged.size
  const portfolio = state.portfolio
  const brokers = brokerRows(portfolio)
  const portfolioGaps = brokerGaps(portfolio)
  const date = state.asOf ?? state.coverage?.asOf ?? portfolio?.asOf
  const month = dateText(date,{month:'long',year:'numeric'})
  const check = issues > 0
  const action = button(check ? 'Statement exceptions' : entries.length ? 'Open Money' : 'Statement coverage',
    () => go('money',check ? {reviewAll:true} : {extras:!entries.length}),'cv-glass')
  action.append(chevron())
  const count = new Intl.NumberFormat('en-SG')
  const headline = check ? issues === 1 ? 'One question.' : count.format(issues)+' to check.'
    : entries.length ? 'At a glance.' : 'Welcome.'
  const single = issues === 1 ? flagged.values().next().value : null
  const detail = warning || (single ? [single.bank,single.amount != null ? money(single.amount,single.currency) : null,
    dateText(single.row.date)].filter(Boolean).join(' · ') : check ? 'Flagged postings across all periods.' :
    entries.length ? count.format(entries.length)+' postings on file.' : 'No bank postings on file.')
  const hero = el('div','cv-hero',el('div','cv-sun'),el('div','cv-birds'),
    el('div','cv-welcome',el('div','cv-kicker',month ? month+'   /   Monthly check-in' : 'Monthly check-in'),
      el('h1','',headline),note(detail),action))

  function line(parent,title,detail,open,iconName,value) {
    const item = button(el('span','cv-copy',el('b','',title),el('small','',detail)),open,'cv-line')
    if (iconName) item.prepend(el('span','cv-disc cv-disc-'+iconName,icon(iconName)))
    if (value) item.append(el('b','',value))
    item.append(chevron())
    parent.append(item)
  }
  const files = el('section','',el('h2','','Statements'))
  const gap = gaps[0]
  const bankDetail = gaps.length ? [gap?.bank,gap?.reason].filter(Boolean).join(' · ') || 'Check statement dates'
    : entries.length ? count.format(entries.length)+' postings' : 'No postings'
  line(files,gaps.length ? 'Coverage gaps' : 'Bank statements',gaps.length > 1 ? gaps.length+' to check' : bankDetail,
    () => go('money',{extras:!!gaps.length}),'money')
  const first = portfolioGaps[0]
  const brokerDetail = portfolioGaps.length > 1 ? portfolioGaps.length+' to check'
    : first ? typeof first === 'string' ? first : [first.broker,first.reason].filter(Boolean).join(' · ')
    : brokers.length ? brokers.length+' on file' : 'No records'
  line(files,'Broker statements',brokerDetail,() => go('invest',{gaps:!!portfolioGaps.length}),'invest')
  if (unmatched.length) line(files,'Unlinked evidence',count.format(unmatched.length)+' records',
    () => go('money',{extras:true}),'money')

  const reports = el('section','',el('h2','','Latest reports'))
  const monthly = list(state.reports?.items ?? state.reports).filter(r => r.cadence === 'monthly')
  function report(domain,kind,title,description) {
    const latest = monthly.filter(r => r.kind === kind).sort((a,b) => b.version-a.version)[0]
    const end = dateText(latest?.end)
    let amount = kind === 'value' && latest && latest.end === portfolio?.asOf &&
      latest.currency === portfolio.currency && latest.revision === (state.sourceRevision ?? state.revision)
        ? money(portfolio.total,portfolio.currency) : null
    let caption = end ? 'Through '+end : description
    if (kind === 'spending' && latest) {
      try {
        const {current,reason} = project(state,latest)
        const stale = latest.revision !== (state.sourceRevision ?? state.revision)
        if (stale || reason || current.reason) {
          caption = (stale ? 'Older version' : reason ? 'Unavailable' : 'Partial')+' · '+caption
        } else if (Number.isSafeInteger(current.minor)) amount = money(current.minor,latest.currency)
      } catch { caption = 'Unavailable · '+caption }
    }
    line(reports,title,caption,() => go('reports',{domain,kind}),null,amount)
  }
  report('finance','spending','Personal spending','Spending over time')
  report('investments','value','Portfolio value','Investment history')
  root.replaceChildren(hero,el('div','cv-home',files,reports))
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
  const upload = typeof context.importBatch === 'function'
    ? button('Import',async () => {
      if (upload.disabled || disposed || !singleOwner(state)) return
      const current = generation
      upload.disabled = true
      try {
        await context.importBatch()
      } catch {
        if (current === generation) status.textContent = 'Import unconfirmed. Check your statements.'
      } finally {
        upload.disabled = !singleOwner(state)
      }
    },'cv-import') : null
  upload?.prepend(icon('import'))
  const wrapper = el('div','cove',el('div','cv-head',el('div','cv-top',brand,nav,upload)),status,main,dialog)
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
    const scoped = singleOwner(state)
    if (upload) upload.disabled = !scoped
    if (!scoped) {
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
    if (name === 'lab') item.setAttribute('aria-label','Strategy Lab')
    nav.append(item)
  }
  function update(next = context.state) {
    if (disposed) return
    state = next ?? {}
    render()
  }
  render()
  // Reports and Lab have their own subscribers. Keep their open forms and
  // selection intact across same-owner publications. An explicit update()
  // always remounts, as do sign-out, invalid snapshots and scope changes.
  function published(next = context.state) {
    if (disposed) return
    const owner = s => s?.ownerId ?? s?.ledger?.ownerId ?? s?.reconciliation?.ownerId ?? s?.portfolio?.ownerId
    if ((page === 'reports' || page === 'lab') && main.firstChild &&
        owner(next) && owner(next) === owner(state) && singleOwner(next)) {
      state = next
      return
    }
    update(next)
  }
  const unsubscribe = context.subscribe?.(published)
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
