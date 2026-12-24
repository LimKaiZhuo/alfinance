import {overview} from './overview.js'
import {el, button, panel, pickerFocus, row, money, note, select, segments, svg, currencyCode, list} from '../shell/view.js'
import {flowLayout, moneyData} from './model.js'

const title = entry => entry.row.label || entry.row.description || entry.row.category || 'Entry'
const amount = entry => money(entry.amount, entry.currency)
const issueText = item => [item.bank ?? item.account, item.end ?? item.date ?? item.previousEnd, item.reason ?? item.status].filter(Boolean).join(' · ')
const textRef = ref => typeof ref === 'string' ? ref : ref?.label ?? ref?.id ?? ref?.sourceId
const readable = code => String(code).replaceAll('-', ' ')
function detail(entry, ui, data) {
  const {categories, entries} = data
  const {row:r, id, evidence, issues, flags} = entry
  const basis = list(r.reasons).findLast(x=>['manual','owner-category','recovered','approved-mapping',
    'evidence-category','imported-category','balanced-items','fee-signal','premium-signal','posting-role'].includes(x))
  const reason = list(r.reasons).map(readable).join(' · ') || r.reason
  const legacy=entry.original?.legacy
  const type=legacy?(legacy.kind==='card'?'KZ credit card':'KZ deposit'):{deposit:'Deposit / debit',card:'Credit card',historical:'KZ history'}[r.kind]
  const box = el('div','cv-detail',row([entry.bank,type].filter(Boolean).join(' · '),amount(entry),r.date),
    row('Category',r.category??'Unknown',basis?readable(basis):r.category?null:reason))
  if(legacy)box.append(row('Flow',legacy.flow?.replaceAll('_',' ')??'Unconfirmed',
    legacy.source?(legacy.source==='human_review'?'KZ review':'KZ accepted rule')+' · Revision '+legacy.revision:legacy.state))
  const cycle=ui.state.coverage?.cycles?.find(x=>x.id===entry.original?.sourceRefs?.[0]?.sourceId)
  if(cycle)box.append(row('Statement through',cycle.end))
  for (const [label,key] of [['Personal spend','spend'],['Outstanding','outstanding'],['Refunded','refunded']]) {
    const value = Object.hasOwn(r,key+'Minor') ? r[key+'Minor'] : r[key]
    if (value !== undefined && (value !== 0 || key === 'spend'))
      box.append(row(label, money(value, entry.currency), value == null ? reason : null))
  }
  for (const item of list(r.items)) box.append(row(item.category, money(item.amountMinor ?? item.amount,entry.currency)))
  if (flags.length) box.append(el('p','cv-alert',flags.map(readable).join(' · ')))
  for (const issue of issues) if (issue.nextStep) box.append(note(issue.nextStep))
  box.append(row('Evidence', evidence.join(' · ') || entry.target, r.confidence))
  for (const proof of list(r.evidence)) {
    if (proof.role) box.append(row(proof.provenance?.channel??proof.type,proof.role,
      [proof.basis,proof.revision == null ? null : 'Revision '+proof.revision].filter(Boolean).join(' · ')))
  }
  for (const key of list(r.relatedIds)) {
    const other = entries.find(e=>e.id === key)
    if (other) box.append(button(row('Related · '+title(other),amount(other),other.row.date),
      ()=>detail(other,ui,data),'cv-link'))
  }
  const refs = [r.sourceRef, ...list(r.sourceRefs), ...list(r.evidence).filter(e => typeof e === 'object')]
    .map(textRef).filter(Boolean)
  const provenance=el('details','cv-original',el('summary','','Source references'))
  if(refs.length)provenance.append(row('Sources',[...new Set(refs)].join(' · ')))
  for(const proof of list(r.evidence))if(proof.sourceRef)provenance.append(row(proof.type,textRef(proof.sourceRef)))
  if(id)provenance.append(note('Entry '+id+(r.revision!=null?' · Revision '+r.revision:'')))
  if(provenance.childElementCount>1)box.append(provenance)
  if (ui.send && id && r.revision != null) {
    const actions = el('div', 'cv-actions')
    const act = (label,action,extra = () => ({})) => actions.append(button(label,
      () => ui.send({action,rid:id,revision:r.revision,...extra()}, actions)))
    if (r.security || flags.some(x=>['possible-repeat','fee-charge','amount-spike','owner-flagged'].includes(x))) act('Mark expected','expected')
    else act('Flag entry','flag')
    if (entry.amount < 0 && (r.category === 'Unresolved transfer' || r.role === 'unresolved')) {
      act('Confirm purchase','purchase')
      act('Confirm funding','funding')
    } else if (entry.amount < 0 && categories.length && (!r.role || r.role === 'purchase') &&
      !['Card payment','Own transfer','Funding','Investment','Savings','Transfer','Income'].includes(r.category)) {
      const options = [['','Choose category'], ...categories.map(c => [c,c])]
      const save = button('Save category', () => ui.send({action:'categorise',rid:id,
        revision:r.revision,category:picker.value,remember:false},actions))
      const picker = select('Category',options,'',value => {save.disabled = !value || value === r.category})
      save.disabled = true
      actions.append(picker,save)
      if(r.kind==='card'&&r.description&&!r.signals?.length&&!/MARKET|MART|PAYPAL|SHOPEE|AMAZON|GRAB|PAYNOW|APPLE|GOOGLE|CARD POSTING/i.test(r.description)&&r.description.length>=5){
       const remember=button('Apply to this merchant',()=>{if(picker.value)ui.send({action:'categorise',rid:id,revision:r.revision,category:picker.value,remember:true},actions)})
       remember.disabled=true
       picker.addEventListener('change',()=>remember.disabled=!picker.value||picker.value==='Unknown')
       actions.append(remember)
      }
    }
    if (r.revision > 0) act('Undo last change','undo')
    box.append(actions)
  }
  ui.sheet(title(entry), box)
}

function entriesList(entries, show) {
  const box = el('div','cv-entries')
  let offset = 0
  function more() {
    const next = entries.slice(offset,offset+20)
    const buttons = next.map(entry => button(row(title(entry),amount(entry),
      [entry.row.date,entry.bank,entry.flags[0] ?? entry.target].filter(Boolean).join(' · ')),() => show(entry),'cv-link'))
    box.append(...buttons)
    if (offset) buttons[0]?.focus()
    offset += next.length
    if (offset < entries.length) {
      const load = button('More entries', () => {load.remove();more()})
      box.append(load)
    }
  }
  more()
  return box
}

function diagram(flow, inspect) {
  const figure = el('figure','cv-flow')
  const chart = svg('svg',{viewBox:'0 0 240 '+flow.height, preserveAspectRatio:'none','aria-hidden':'true'})
  chart.style.height = flow.height+'px'
  const color = node => ['Check','No evidence'].includes(node.label) ? 'var(--cv-clay)'
    : ['var(--cv-jade)','var(--cv-blue)','var(--cv-gold)','var(--cv-plum)'][flow.right.indexOf(node)%4]
  const key = el('div','cv-key')
  for (const link of flow.links) {
    const {y1,y2,size,from,to,entries} = link
    const curve = 'M6 '+y1+' C112 '+y1+' 128 '+y2+' 234 '+y2+' v'+size+
      ' C128 '+(y2+size)+' 112 '+(y1+size)+' 6 '+(y1+size)+'Z'
    const ribbon = svg('path',{d:curve,fill:color(to)})
    const flagged = entries.filter(x => x.needsReview).length
    const label = from.label + ' → ' + to.label + (flagged ? ' · '+flagged+' to check' : '')
    const open = () => inspect(label, entries)
    ribbon.onclick = open
    chart.append(ribbon)
    const swatch = el('i','cv-dot')
    swatch.style.backgroundColor = color(to)
    const item = button(el('span','cv-between',el('span','',swatch,label),
      el('b','',money(link.amount,flow.currency))),open,'cv-link')
    item.onfocus = item.onpointerenter = () => ribbon.classList.add('cv-lit')
    item.onblur = item.onpointerleave = () => ribbon.classList.remove('cv-lit')
    key.append(item)
  }
  for (const [nodes,x] of [[flow.left,0],[flow.right,234]]) {
    for (const node of nodes) chart.append(svg('rect',{x,y:node.y,width:6,height:node.height,
      rx:2,fill:x ? color(node) : 'var(--cv-ink)'}))
  }
  figure.append(el('figcaption','cv-between', el('span','','Statements'), el('span','','Evidence')),chart,key)
  return figure
}

export function mountMoney(root, ui) {
  const data = moneyData(ui.state)
  const currencies = [...new Set(data.entries.map(x => x.currency).filter(currencyCode))]
  if(ui.state.coverage?.audit){
    const current=ui.state.asOf.slice(0,7)
    data.periods=[...new Set([current,...data.periods,...ui.state.coverage.cycles.map(c=>c.end.slice(0,7))])].sort().reverse()
  }
  let period = data.periods[0] ?? '', currency = '', direction = '', filter = 'review'
  let expanded=!!ui.options.extras
  const detailFor = entry => detail(entry,ui,data)
  function render(focus) {
    const month = data.entries.filter(x => x.period === period)
    const choices = currencies.filter(c => month.some(x => x.currency === c))
    if (!choices.includes(currency)) currency = choices[0]
    const scoped = month.filter(x => x.currency === currency)
    const out = scoped.filter(x => x.amount < 0), incoming = scoped.filter(x => x.amount > 0)
    if (!direction || !out.length || !incoming.length) direction = out.length ? 'out' : 'in'
    const flow = flowLayout(direction === 'out' ? out : incoming)
    const toolbar = el('div','cv-between',el('h1','','Money'))
    const filters = el('div','cv-actions')
    if (data.periods.length) filters.append(select('Statement month',data.periods.map(p => [p,p]),period,
      p => {period=p;render('Statement month')}))
    if(ui.state.coverage?.audit&&!expanded){
      overview(root,ui,data,month,period,filters,(label,entries)=>ui.sheet(label,entriesList(entries,detailFor)),
       detailFor,()=>{expanded=true;render()})
      if(focus)pickerFocus(root,focus)
      return
    }
    if(ui.state.coverage?.audit)toolbar.replaceChildren(button('‹ Money',()=>{expanded=false;render()}),filters)
    if (choices.length > 1) filters.append(select('Currency',choices.map(c => [c,c]),currency,
      c => {currency=c;render('Currency')}))
    toolbar.append(filters)
    const graph = panel('Evidence flow')
    if (data.warning) graph.append(note(data.warning))
    if (flow) {
      const total = el('strong','cv-amount',money(flow.total,currency))
      const control = out.length && incoming.length ? segments('Posting direction',[['out','Out'],['in','In']],direction,
        key => {direction=key;render(key)}) : null
      graph.append(el('div','cv-between', total, control),
        note(direction === 'in' ? 'Gross credits, including refunds' : 'Gross debits, including transfers'),
        diagram(flow,(label,entries) => ui.sheet(label,entriesList(entries,detailFor))))
    } else graph.append(note(scoped.some(x => x.amount) ? 'Total unavailable. Check the source amounts.' :
      'No dated statement amounts in this view.'))
    const review = scoped.filter(x => x.needsReview)
      .sort((a,b) => (a.issues[0]?.priority ?? 4) - (b.issues[0]?.priority ?? 4))
    const results = panel('Transactions',segments('Entry filter',[['review','To check · '+review.length],['all','All · '+scoped.length]],
      filter,key => {filter=key;render(key)}))
    const shown = filter === 'review' ? review : scoped
    results.append(shown.length ? entriesList(shown,detailFor) :
      note(scoped.length ? 'No flagged entries for this selection.' : 'No entries for this selection.'))
    const column = el('div','cv-stack',results)
    const gaps = list(ui.state.coverage?.gaps ?? ui.state.ledger?.coverage?.gaps ?? ui.state.coverage)
    if (gaps.length || data.unmatched.length || data.missing.length) {
      const extras = panel('Across all periods')
      if (data.missing.length) extras.append(button('Incomplete entries · '+data.missing.length,
        () => ui.sheet('Missing date, amount or currency',entriesList(data.missing,detailFor))))
      if (data.unmatched.length) extras.append(button('Unlinked evidence · '+data.unmatched.length,()=>{
        const details = el('div','cv-entries')
        for (const item of data.unmatched) {
          const total = Object.hasOwn(item,'totalMinor') ? item.totalMinor :
            Object.hasOwn(item,'amountMinor') ? item.amountMinor : item.total
          details.append(row(item.type || 'Unlinked evidence',money(total,item.currency),
            [item.merchant,item.date,item.reason ? readable(item.reason) : 'No linked posting',textRef(item.sourceRef)]
              .filter(Boolean).join(' · ')))
          for (const id of list(item.candidateIds)) {
            const candidate = data.entries.find(e=>e.id === id)
            if (candidate) details.append(button('Inspect '+title(candidate),()=>detailFor(candidate)))
          }
        }
        ui.sheet('Unlinked evidence',details)
      }))
      for (const gap of gaps) extras.append(note(issueText(gap)))
      extras.dataset.focus = 'extras'
      column.append(extras)
    }
    root.replaceChildren(toolbar,el('div','cv-grid',graph,column))
    if (focus) pickerFocus(root,focus)
  }
  render()
  if (ui.options.reviewAll) ui.sheet('Statement exceptions',entriesList(
    data.entries.filter(e => e.needsReview || data.missing.includes(e)).sort((a,b)=>
     (a.issues[0]?.priority??4)-(b.issues[0]?.priority??4)||Math.abs(b.amount)-Math.abs(a.amount)),detailFor))

}
