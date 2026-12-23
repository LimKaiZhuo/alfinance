"""Conservative dated holdings. No trade or broker connection."""
from decimal import Decimal,localcontext
import re,json
from datetime import date
from store import token,sources,put,require,encode,digest
from finance import baseline_data,current,record,valid_id

def decimal(s):
    require(isinstance(s,str) and re.fullmatch(r'-?(?:0|[1-9]\d{0,9})(?:\.\d{1,12})?',s),'decimal required')
    return Decimal(s)

def currency(s):
    return isinstance(s,str) and bool(re.fullmatch('[A-Z]{3}',s))

def snapshot(db,x,key=None):
    x=json.loads(encode(x))
    require(set(x)=={'broker','date','currency','nav','positions','cash','flows','openingCash','flowStart'},'snapshot shape')
    require(x['broker'] in ('IBKR','Tiger') and currency(x['currency']) and date.fromisoformat(x['date']).isoformat()==x['date'] and date.fromisoformat(x['date'])<=date.today(),'snapshot scope')
    require(isinstance(x['positions'],list) and isinstance(x['flows'],list) and len(x['positions'])<500 and len(x['flows'])<10000,'snapshot size')
    symbols=set()
    with localcontext() as ctx:
        ctx.prec=48
        stock=Decimal(0)
        for p in x['positions']:
            require(set(p) in ({'instrument','units','value'},{'instrument','units','value','cost'}) and valid_id(p['instrument']) and p['instrument'] not in symbols,'instrument')
            require(decimal(p['units'])>0 and decimal(p['value'])>=0,'negative position')
            if 'cost' in p:require(decimal(p['cost'])>=0,'cost basis')
            stock+=decimal(p['value']);symbols.add(p['instrument'])
        cash=decimal(x['cash'])
        require(stock+cash==decimal(x['nav']),'broker total')
        require(x['openingCash'] is not None or not x['flows'],'flows need opening balance')
        used=set()
        if x['openingCash'] is not None:
            require(date.fromisoformat(x['flowStart']).isoformat()==x['flowStart']<=x['date'],'flow coverage')
            balance=decimal(x['openingCash'])
            for f in x['flows']:
                if 'reference' in f:
                    reference=f.pop('reference')
                    require(key and valid_id(reference) and len(reference)>=6 and f['kind'] in ('deposit','withdrawal'),'broker reference')
                    f['match']=token(key,reference)
                else:require('match' not in f,'invalid match')
                require(set(f)-{'match'}=={'id','date','kind','amount'} and valid_id(f['id']) and f['id'] not in used,'flow identity')
                require(f['kind'] in ('deposit','withdrawal','trade','dividend','fees','tax','fx','internal') and date.fromisoformat(f['date'])<=date.fromisoformat(x['date']),'flow')
                require(date.fromisoformat(f['date']).isoformat()==f['date']>=x['flowStart'],'outside flow period')
                delta=decimal(f['amount'])
                require(delta and (f['kind'] not in ('deposit','dividend') or delta>0) and (f['kind'] not in ('withdrawal','fees','tax') or delta<0),'flow direction')
                balance+=delta;used.add(f['id'])
            require(balance==cash,'cash control')
        else:require(x['flowStart'] is None,'unsupported flow period')
    return put(db,'broker',dict(x,id='broker:'+x['broker']+':'+x['date']))

def reports(db):
    p=baseline_data(db);result={}
    for b in p.get('positionTotals',[]):
        positions=[{k:r[k] for k in ['instrument','currency','units','value']} for r in p['positions'] if r['broker']==b['broker']]
        result[b['broker']]=dict(broker=b['broker'],currency=b['currency'],date=b['date'],nav=b['nav'],cash=b.get('navCash',b.get('cash')),positions=positions,
            status='Published snapshot',fx=[{k:g[k] for k in ('currency','rate','rateDate')} for g in b.get('groups',[])],flows=None)
    if 'tiger' in p:
        b=p['tiger']
        result['Tiger']=dict(broker='Tiger',currency=b['currency'],date=b['date'],nav=b['nav'],cash=b['convertedCash'],positions=b['positions'],
            status='Statement observation',fx=[{k:g[k] for k in ('currency','rate','rateDate')} for g in b['cash']],flows=None)
    for b in sorted(sources(db,'broker'),key=lambda x:x['date']):
        old=result.get(b['broker'])
        if old and b['date']<=old['date']:continue
        result[b['broker']]=dict(broker=b['broker'],currency=b['currency'],date=b['date'],nav=b['nav'],cash=b['cash'],positions=b['positions'],
            status='Owner-staged snapshot',openingCash=b['openingCash'],flowStart=b['flowStart'],fx=[],flows=[{k:f[k] for k in ('date','kind','amount')} for f in b['flows']] if b['openingCash'] is not None else None)
    return list(result.values())

def approve_main(db,x):
    require(set(x)=={'version','weights','mapping','cashPolicy','brokers'} and valid_id(x['version']) and x['cashPolicy']=='excluded','Main scope')
    require(set(x['brokers']) in ({'IBKR'},{'Tiger'},{'IBKR','Tiger'}) and len(x['brokers'])==len(set(x['brokers'])),'broker scope')
    weights=x['weights']
    require(isinstance(weights,dict) and all(valid_id(k) and type(v)==int and v>0 for k,v in weights.items()) and sum(weights.values())==10000,'weights in basis points')
    require(isinstance(x['mapping'],dict) and all(re.fullmatch(r'(?:IBKR|Tiger):[a-zA-Z0-9_-]{1,64}',k) and valid_id(v) for k,v in x['mapping'].items()),'mapping')
    rev,old=current(db).get('Main',(0,{}))
    if old==x:return
    require(all(json.loads(v[0])['version']!=x['version'] for v in db.execute("select details from decisions where id='Main'")),'new Main version required')
    record(db,'Main',rev,x)

def compare(brokers,target):
    if not target:return 'Awaiting an explicitly approved Main target',[]
    if set(x['broker'] for x in brokers)!=set(target['brokers']):return 'Broker coverage differs from target',[]
    if len(set((x['currency'],x['date']) for x in brokers))!=1:return 'Align statement dates and currencies',[]
    age=(date.today()-date.fromisoformat(brokers[0]['date'])).days
    if not 0<=age<=45:return 'A fresh statement is needed',[]
    by_symbol={}
    for b in brokers:
        rates={f['currency']:Decimal(f['rate']) for f in b['fx'] if f['rateDate']==b['date']}
        for p in b['positions']:
            symbol=target['mapping'].get(b['broker']+':'+p['instrument'])
            if not symbol:return 'Instrument mapping incomplete',[]
            ccy=p.get('currency',b['currency'])
            if ccy!=b['currency'] and ccy not in rates:return 'Missing dated FX',[]
            value=Decimal(p['value'])*rates.get(ccy,Decimal(1))
            by_symbol[symbol]=by_symbol.get(symbol,0)+value
    total=sum(by_symbol.values())
    if total<=0:return 'No invested assets',[]
    return 'Invested assets · cash excluded',[
        {'instrument':s,'held':round(float(100*by_symbol.get(s,0)/total),2),'target':target['weights'].get(s,0)/100}
        for s in sorted(set(by_symbol)|set(target['weights']))]

def portfolio(db):
    brokers=reports(db);main=current(db).get('Main',(0,None))[1]
    reason,allocation=compare(brokers,main)
    return dict(brokers=brokers,main=main,allocation=allocation,reason=reason)

def export(db):
    p=portfolio(db)
    require(p['brokers'],'no broker snapshots')
    data={'schema':1,'brokers':p['brokers'],'approvedMain':p['main'],
          'assumptions':['Observed values only','Flows cover the included reports only','No price refresh or trading','Missing values are unknown']}
    return dict(data,snapshot=digest(data))
