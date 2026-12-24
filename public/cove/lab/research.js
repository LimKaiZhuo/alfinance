import {day,token,label,requireValid as check} from '../reports/validation.js'
import {element,row,hint,heading,money,dateLabel,svg} from '../reports/ui.js'

// Only dated, net-of-cost simulated values from a saved agent study. The
// benchmark must use identical capital and contribution dates.
export function study(e,end) {
 const fields=['title','assumptions','costs','benchmark','sourceRef','points','currency','kind']
 check(e.kind==='study'&&e.currency==='SGD'&&token(e.sourceRef))
 check(['title','benchmark','costs','assumptions'].every(k=>label(e[k],k==='assumptions'?480:96)&&!/(?:https?:|www\.|javascript:|data:)/i.test(e[k])))
 check(Array.isArray(e.points)&&e.points.length>=2&&e.points.length<=600)
 let prior=''
 for(const p of e.points){
  check(p?.constructor===Object&&Object.keys(p).sort().join(',')==='benchmarkMinor,capitalMinor,date,valueMinor')
  check(day(p.date)&&p.date>prior&&p.date<=end)
  check([p.benchmarkMinor,p.capitalMinor,p.valueMinor].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e14))
  prior=p.date
 }
 const start=e.points[0]
 check(start.valueMinor===start.benchmarkMinor&&start.capitalMinor===start.valueMinor)
 return Object.fromEntries(fields.map(k=>[k,e[k]]))
}
export function studyPage(e,back) {
 const format=money(e.currency),ps=e.points
 const values=ps.flatMap(p=>[p.valueMinor,p.benchmarkMinor])
 const low=Math.min(...values),top=Math.max(...values)
 const padding=Math.max(1,Math.round((top-low)*.1))
 const floor=Math.max(0,low-padding),ceiling=top+padding
 const plot=svg('svg',{viewBox:'0 0 600 200',preserveAspectRatio:'none','aria-hidden':true})
 const t0=Date.parse(ps[0].date),duration=Date.parse(ps.at(-1).date)-t0
 for(const k of ['benchmarkMinor','valueMinor']){
  const d=ps.map((p,i)=>(i?'L':'M')+600*(Date.parse(p.date)-t0)/duration+' '+(196-190*(p[k]-floor)/(ceiling-floor))).join(' ')
  plot.append(svg('path',{d,class:k==='valueMinor'?'cr-line':'cr-line cr-prior'}))
 }
 const slider=element('input'),view=element('section','cr-orders')
 slider.type='range'
 slider.min='0'
 slider.max=slider.value=String(ps.length-1)
 slider.setAttribute('aria-label','Study date')
 slider.oninput=()=>{
  const p=ps[Number(slider.value)]
  view.replaceChildren(heading(dateLabel(p.date)),row('Strategy',format(p.valueMinor)),row(e.benchmark,format(p.benchmarkMinor)),
   row('Net capital',format(p.capitalMinor)),row('Difference',format(p.valueMinor-p.benchmarkMinor)))
  slider.setAttribute('aria-valuetext',dateLabel(p.date)+' · '+format(p.valueMinor))
 }
 slider.oninput()
 return element('div','',row(back,hint('Hypothetical · '+e.currency)),element('h1','',e.title),
  hint(ps[0].date+' – '+ps.at(-1).date+' · Dashed line · '+e.benchmark),
  element('div','cr-growth',hint(format(ceiling)),plot,hint(format(floor)),slider),view,
  element('details','cr-note',element('summary','','Assumptions & costs'),hint(e.assumptions),hint(e.costs),hint('Agent study · '+e.sourceRef)))
}
