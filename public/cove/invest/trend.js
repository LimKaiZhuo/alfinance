import {el, note, money, svg, segments, pickerFocus, isDay, currencyCode} from '../shell/view.js'

export const ranges = ['1W','1M','3M','6M','YTD','1Y','5Y']

export function periodStart(date, range) {
  if (!isDay(date) || !ranges.includes(range)) return null
  if (range === 'YTD') return (Number(date.slice(0,4))-1)+'-12-31'
  const end = new Date(date)
  if (range === '1W') end.setUTCDate(end.getUTCDate()-7)
  else {
    const months = parseInt(range) * (range.endsWith('Y') ? 12 : 1)
    const day = end.getUTCDate()
    end.setUTCMonth(end.getUTCMonth()-months,1)
    const last = new Date(end)
    last.setUTCMonth(last.getUTCMonth()+1,0)
    end.setUTCDate(Math.min(day,last.getUTCDate()))
  }
  return end.toISOString().slice(0,10)
}

export function windowData(history, currency, range, metric) {
  if (!currencyCode(currency) || !['gainMinor','valueMinor'].includes(metric)) return null
  const known = history.filter(x => x.currency === currency)
  if (!known.length || known.some(x => !isDay(x.date))) return null
  known.sort((a,b) => a.date.localeCompare(b.date))
  const end = known.at(-1).date, start = periodStart(end,range)
  if (!start) return null
  const points = known.filter(x => x.date >= start)
  if (new Set(points.map(x => x.date)).size !== points.length) return null
  const base = points[0][metric]
  return {start,end,points:points.map(p => {
    const value = Number.isSafeInteger(p[metric]) ? p[metric] : null
    const change = value !== null && Number.isSafeInteger(base) && Number.isSafeInteger(value-base)
      ? value-base : null
    return {date:p.date,value,change,reason:p.reason}
  })}
}

// Prefer the portfolio engine's exact boundary marks and coverage decisions.
export function projectionWindow(portfolio, result, range, metric) {
  if (!result || result.range !== range || result.currency !== portfolio.currency ||
      result.ownerId !== portfolio.ownerId || result.revision !== portfolio.revision ||
      result.current?.end !== portfolio.asOf || !Array.isArray(result.current?.series)) return null
  const history = result.current.series.map(p=>({date:p.date, currency:result.currency,
    gainMinor:p.gain,valueMinor:p.value,reason:p.reason?.replaceAll('-', ' ')}))
  const data = windowData(history,result.currency,range,metric)
  if (!data || data.start !== result.current.start || data.points[0]?.date !== data.start ||
      data.end !== portfolio.asOf) return null
  return {...data,current:result.current, prior:result.prior}
}

export function trend(history,currency,portfolio,project) {
  let range = '1Y', metric = 'gainMinor'
  const wrap = el('div','cv-trend')
  function draw(focus) {
    const modes = segments('Measure',[['gainMinor','Gains'],['valueMinor','Value']],metric,
      key => {metric=key;draw(key)})
    const periods = segments('Chart period',ranges.map(x => [x,x]),range,key => {range=key;draw(key)})
    const result = project ? projectionWindow(portfolio,project(range),range,metric)
      : windowData(history,currency,range,metric)
    wrap.replaceChildren(modes)
    if (!result) wrap.append(note('Check the portfolio dates and currency.'))
    else {
      const {start,end,points} = result
      const gain = metric === 'gainMinor'
      const values = points.map(x => x.value).filter(x => x != null)
      const amount = el('strong','cv-amount')
      const text = note('')
      const caption = el('div','cv-between',el('span','',start),el('span','',end))
      const label = el('div','cv-readout',amount,text)
      label.setAttribute('aria-live','polite')
      wrap.append(label)
      function read(p) {
        amount.textContent = money(p.value,currency)
        text.textContent = p.date+' · '+(p.value == null ? p.reason || 'No observation'
          : p.change == null || points.length === 1 ? 'No comparison'
          : (p.change > 0 ? '+' : '')+money(p.change,currency)+' since '+points[0].date)
      }
      read(points.at(-1))
      if (values.length) {
        const low = values.reduce((a,b)=>Math.min(a,b)), high = values.reduce((a,b)=>Math.max(a,b))
        const span = Date.parse(end)-Date.parse(start)
        const line = svg('svg',{viewBox:'0 0 300 134',preserveAspectRatio:'none','aria-hidden':'true'})
        const x = p => span ? 6+288*(Date.parse(p.date)-Date.parse(start))/span : 150
        const y = p => low === high ? 67 : 124-114*(p.value-low)/(high-low)
        let d = '', connected = false
        for (const p of points) {
          if (p.value == null) {connected=false;continue}
          d += (connected ? 'L' : 'M')+x(p)+' '+y(p)
          connected = true
          line.append(svg('circle',{cx:x(p),cy:y(p),r:1.7,fill:'currentColor'}))
        }
        line.append(svg('path',{d,stroke:'currentColor',fill:'none','stroke-width':2,'vector-effect':'non-scaling-stroke'}))
        const cursor = svg('line',{y1:0,y2:134,stroke:'currentColor','stroke-dasharray':'3 4'})
        const marker = svg('circle',{r:4,fill:'currentColor',stroke:'white'})
        line.append(cursor,marker)
        const plot = el('div','cv-plot',line)
        plot.setAttribute('role','slider')
        plot.setAttribute('aria-label','Observation date')
        plot.setAttribute('aria-valuemin','1')
        plot.setAttribute('aria-valuemax',String(points.length))
        plot.tabIndex = 0
        let selected
        function move(index) {
          selected = Math.max(0,Math.min(points.length-1,index))
          const p = points[selected]
          read(p)
          plot.setAttribute('aria-valuenow',String(selected+1))
          plot.setAttribute('aria-valuetext',p.date+' '+(p.value == null ? 'Unavailable' : amount.textContent))
          cursor.setAttribute('x1',x(p))
          cursor.setAttribute('x2',x(p))
          marker.setAttribute('cx',x(p))
          marker.setAttribute('cy',p.value == null ? -10 : y(p))
        }
        function scrub(event) {
          const rect = plot.getBoundingClientRect()
          const pixel = 300*(event.clientX-rect.left)/rect.width
          let nearest = 0
          for (const [i,p] of points.entries()) if (Math.abs(x(p)-pixel)<Math.abs(x(points[nearest])-pixel)) nearest=i
          move(nearest)
        }
        plot.onpointerdown = e => {plot.setPointerCapture(e.pointerId);scrub(e)}
        plot.onpointermove = e => {if (plot.hasPointerCapture(e.pointerId)) scrub(e)}
        plot.onkeydown = e => {
          const index = {ArrowRight:selected+1,ArrowUp:selected+1,ArrowLeft:selected-1,ArrowDown:selected-1,
            Home:0,End:points.length-1}[e.key]
          if (Number.isInteger(index)) {e.preventDefault();move(index)}
        }
        move(points.length-1)
        wrap.append(plot)
      }
      if (result.current) {
        const {current,prior} = result
        if (gain) {
          const rate = Number.isInteger(current.returnBps) ? (current.returnBps/100)+'% return' : 'Return unavailable'
          wrap.append(note(rate+' · Prior gains '+money(prior?.gain,currency)))
        }
        if (current.flows) wrap.append(note('Net contributions '+money(current.flows.netExternal,currency)))
      }
      wrap.append(caption,note(gain ? 'Cumulative gains exclude deposits and withdrawals.' :
        'Portfolio value includes deposits and withdrawals.'))
    }
    wrap.append(periods)
    if (focus) pickerFocus(wrap,focus)
  }
  draw()
  return wrap
}
