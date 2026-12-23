"""Reconciliation service. Owner decisions and safety flags are independent."""
import re,json
from collections import Counter,defaultdict
from datetime import date
from decimal import Decimal
from store import put,sources,write,checks,token,encode,digest,check_key,require,Check,stored_baseline

CATEGORIES=('Dining','Groceries','Transport','Household','Shopping','Services','Subscriptions','Insurance','Housing','Utilities','Tax','Health','Education','Travel','Fees','Entertainment','Other','Unknown')
CODE=r'[A-Za-z0-9_-]{1,64}'
def valid_id(x):
    return isinstance(x,str) and bool(re.fullmatch(CODE,x))
def money(x):
    return type(x) is int and 0<x<10**12

def baseline_data(db):
    s=stored_baseline(db)
    return json.loads(s['text']) if s else {}

def movements(db):
    meta={s['id']:s for s in sources(db,'statement')}
    for r in db.execute('select * from postings order by day,id'):
        a=meta[r['source']]
        yield dict(id=r['id'],date=r['day'],amount=r['amount'],bank=a['bank'],kind=a['kind'],
                   currency=a['currency'],period=a['end'][:7],account=a['account'],**json.loads(r['details']))
    original=baseline_data(db)
    for r in original.get('rows',[]):
        yield dict(id=r['id'],date=r['date'],amount=r['amount'],bank='UOB',kind='historical',
                   currency='SGD',period=r['date'][:7],account=r['alias'],description='Imported entry',
                   original=r['category'],ref='',signals=[])

def evidence(db,key,x):
    """Only local owner tool calls this. Evidence can never request an action."""
    fields={'type','id','date','currency','total','merchant','bank','items','share','reference','confidence','paidBy','bill'}
    require(isinstance(x,dict) and set(x)<=fields and valid_id(x.get('id')),'evidence schema')
    kind=x.get('type')
    require(kind in ('receipt','invoice','alert','tabby','settlement','waiver','wallet','instalment'),'evidence type')
    require(isinstance(x.get('date'),str) and date.fromisoformat(x['date']).isoformat()==x['date'],'evidence date')
    require(re.fullmatch('[A-Z]{3}',x.get('currency','')) and x.get('bank') in ('UOB','DBS',None),'evidence scope')
    require(money(x.get('total')) or (kind=='waiver' and x.get('total') is None),'evidence total')
    require(x.get('confidence') in ('supported','uncertain'),'evidence confidence')
    label=x.get('merchant','')
    require(isinstance(label,str) and len(label)<=80 and not re.search(r'://|@|\d{6}|[\x00-\x1f]',label),'merchant')
    items=x.get('items',[])
    require(type(items)==list and len(items)<=150,'receipt items')
    if items:
        require(kind in ('receipt','invoice','wallet') and all(type(a)==dict and set(a)=={'category','amount'} and
                a['category'] in CATEGORIES and money(a['amount']) for a in items) and
                sum(a['amount'] for a in items)==x['total'],'item allocations')
    if kind=='tabby':
        require(x.get('paidBy') in ('me','other') and type(x.get('share'))==int and 0<=x['share']<=x['total'],'Tabby split')
    else:require('share' not in x and 'paidBy' not in x,'unexpected split')
    if kind=='settlement':require(valid_id(x.get('bill')),'settlement bill')
    else:require('bill' not in x,'unexpected bill')
    data={**x,'id':token(key,kind,x['id'])}
    if 'bill' in x:data['bill']=token(key,'tabby',x['bill'])
    if 'reference' in x:
        require(valid_id(x['reference']) and len(x['reference'])>=6,'invalid reference')
        data['reference']=token(key,x['reference'])
    return put(db,'evidence',data)

def link(db,origin,target,role,amount):
    require(origin!=target and type(amount)==int and amount>=0,'invalid link')
    db.execute('insert into links values(?,?,?,?,?)',(digest([origin,target,role]),origin,target,role,amount))

def gap(a,b):
    return abs((date.fromisoformat(a['date'])-date.fromisoformat(b['date'])).days)

def merchant(name):
    return re.sub('[^A-Z0-9]','',name.upper())

def match(x,r):
    if r['kind']=='historical':return False  # The snapshot has no merchant or bank reference.
    if x['confidence']!='supported' or x['currency']!=r['currency'] or x.get('bank',r['bank'])!=r['bank']:return False
    credit=x['type'] in ('settlement','waiver')
    if not x.get('total') or x['total']!=(r['amount'] if credit else -r['amount']) or gap(x,r)>6:return False
    tags=set(r['signals'])
    if x['type']=='settlement' and (r['kind']!='deposit' or not tags&{'transfer','paynow'} or tags&{'payment','tax','interest','fee','late','refund','wallet'}):return False
    if x['type']=='waiver' and not (r['kind']=='card' and 'refund' in tags and tags&{'late','fee','interest'}):return False
    if x['type']=='tabby' and tags&{'transfer','payment','wallet','paynow','instalment','fee','interest','late'}:return False
    if x.get('reference'):return x['reference']==r['ref']
    if credit or x['type']=='alert':return False
    name=merchant(x.get('merchant',''))
    return len(name)>=4 and name==merchant(r['description']) and gap(x,r)<=3 and not set(r['signals'])&{'payment','transfer','wallet'}

def select_unique(pairs):
    before=Counter(a for a,b in pairs);after=Counter(b for a,b in pairs)
    return [(a,b) for a,b in pairs if before[a]==after[b]==1]

def reconcile(db):
    """Replace derived links in the caller's transaction. No money is created here."""
    require(db.in_transaction,'transaction required')
    rows={r['id']:r for r in movements(db)}
    docs={s['id']:s for s in sources(db,'evidence')}
    db.execute('delete from links')
    settlements=[]
    for kind in ('tabby','receipt','invoice','alert','settlement','waiver','wallet','instalment'):
        pairs=[(x['id'],r['id']) for x in docs.values() if x['type']==kind and x.get('paidBy')!='other' for r in rows.values() if match(x,r)]
        for origin,target in select_unique(pairs):
            if kind!='settlement':link(db,origin,target,'evidence',0)
            else:settlements.append((origin,target))
    # Never merge on amount alone. A bank payment needs complementary card and account descriptors.
    debits=[r for r in rows.values() if r['amount']<0]
    credits=[r for r in rows.values() if r['amount']>0]
    pairs=[]
    for credit in credits:
        if credit['kind']!='card' or 'payment' not in credit['signals']:continue
        for debit in debits:
            if (debit['kind']=='deposit' and debit['bank']==credit['bank'] and 'payment' in debit['signals']
                and debit['currency']==credit['currency'] and debit['amount']==-credit['amount'] and gap(debit,credit)<=4):
                pairs.append((debit['id'],credit['id']))
    for a,b in select_unique(pairs):link(db,a,b,'repayment',rows[b]['amount'])
    for credit in credits:
        if 'payment' in credit['signals'] or not credit['ref']:continue
        options=[x for x in debits if x['ref']==credit['ref'] and x['date']<=credit['date'] and x['currency']==credit['currency'] and
                 not set(x['signals'])&{'wallet','payment','transfer','instalment'} and
                 (not set(credit['signals'])&{'interest','fee','late'} or set(x['signals'])&set(credit['signals'])&{'interest','fee','late'}) and
                 (('tax' in x['signals'] and 'tax' in credit['signals']) or ('refund' in credit['signals'] and x['account']==credit['account']))]
        if len(options)==1:
            x=options[0]
            used=db.execute("select coalesce(sum(amount),0) from links where target=? and role='refund'",(x['id'],)).fetchone()[0]
            if credit['amount']+used<=-x['amount']:link(db,credit['id'],x['id'],'refund',credit['amount'])
    # A shared bank reference on two different owned accounts is required.
    paired={v for t in db.execute("select origin,target from links where role in ('repayment','refund')") for v in t}
    def eligible(r):
        tags=set(r['signals'])
        return (r['id'] not in paired and r['kind']=='deposit' and r['ref'] and tags&{'transfer','paynow'}
                and not tags&{'wallet','instalment','payment','tax','fee','interest','late','refund'})
    pairs=[(a['id'],b['id']) for a in debits if eligible(a) for b in credits if eligible(b)
           and a['account']!=b['account'] and a['ref']==b['ref'] and a['amount']==-b['amount']
           and a['currency']==b['currency'] and gap(a,b)<=2]
    for a,b in select_unique(pairs):
        link(db,a,b,'internal',rows[b]['amount']);paired.update([a,b])
    candidates=[];amounts={}
    for broker in sources(db,'broker'):
        for flow in broker['flows']:
            if flow['kind'] not in ('deposit','withdrawal') or not flow.get('match'):continue
            for r in rows.values():
                if (eligible(r) and r['ref']==flow['match'] and gap(r,flow)<=4 and
                    broker['currency']==r['currency'] and Decimal(flow['amount'])*100==-r['amount']):
                    fid=broker['id']+'#'+flow['id']
                    candidates.append((r['id'],fid));amounts[r['id']]=abs(r['amount'])
    for a,b in select_unique(candidates):
        link(db,a,b,'broker',amounts[a]);paired.add(a)
    reserved=paired|{r[0] for r in db.execute("select origin from links where role='refund' union select target from links where role='repayment'")}
    for origin,target in settlements:
        x=docs[origin];bank=rows[target]
        if bank['id'] in reserved:continue
        bill=docs.get(x['bill'])
        if not bill or bill['type']!='tabby' or bill['paidBy']!='me' or bill['currency']!=x['currency'] or x['date']<bill['date']:continue
        purchase=db.execute("select target from links where origin=? and role='evidence'",(bill['id'],)).fetchone()
        if not purchase or bank['date']<rows[purchase[0]]['date']:continue
        used=db.execute("select coalesce(sum(amount),0) from links where target=? and role='received'",(bill['id'],)).fetchone()[0]
        if db.execute("select 1 from links where role='refund' and target=?",(purchase[0],)).fetchone():continue
        if used+x['total']<=bill['total']-bill['share']:
            link(db,origin,target,'evidence',0)
            link(db,bank['id'],bill['id'],'received',x['total']);reserved.add(bank['id'])

def current(db):
    return {r['id']:(r['revision'],json.loads(r['details'])) for r in db.execute('select * from decisions order by revision')}

def record(db,rid,rev,data):
    db.execute('insert into decisions values(?,?,?)',(rid,rev+1,encode(data)))

def decide(db,rid,revision,action,category=None,remember=False):
    require(db.in_transaction and type(revision)==int,'decision')
    row=next((r for r in movements(db) if r['id']==rid),None)
    require(row,'unknown posting')
    rev,d=current(db).get(rid,(0,{}))
    require(revision==rev,'stale decision')
    if action=='undo':
        require(rev,'nothing to undo')
        prev=db.execute('select details from decisions where id=? and revision=?',(rid,rev-1)).fetchone()
        d=json.loads(prev[0]) if prev else {}
    elif action=='expected':d={**d,'expected':True}
    elif action=='flag':d={**d,'expected':False}
    elif action in ('purchase','funding'):
        require(row['amount']<0 and set(row['signals'])&{'wallet','instalment','transfer','paynow','payment'},'movement kind')
        d={**d,'purpose':action}
    elif action=='categorise':
        require(row['amount']<0 and category in CATEGORIES and type(remember)==bool,'category')
        require(not remember or (category!='Unknown' and safe_rule(row)),'unsafe rule')
        d={**d,'category':category,'remember':remember}
    else:raise Check('unsupported action')
    record(db,rid,rev,d)

def safe_rule(r):
    return (r['kind']=='card' and len(merchant(r['description']))>=5 and not r['signals'] and
            not re.search('MARKET|MART|PAYPAL|SHOPEE|AMAZON|GRAB|PAYNOW|APPLE|GOOGLE',r['description'],re.I))

def overview(db):
    rows=list(movements(db));dec=current(db);docs={d['id']:d for d in sources(db,'evidence')}
    rules=defaultdict(set);attached=defaultdict(list);roles=defaultdict(dict);received=Counter();refund=Counter()
    for linkrow in db.execute('select * from links'):
        a,b,t,n=(linkrow[k] for k in ['origin','target','role','amount'])
        if t=='evidence':attached[b].append(docs[a])
        else:
            roles[a][t]=b
            if t in ('repayment','internal'):roles[b][t]=a
            if t=='received':received[b]+=n
            if t=='refund':refund[b]+=n
    for r in rows:
        d=dec.get(r['id'],(0,{}))[1]
        if d.get('remember'):rules[(r['account'],r['description'])].add(d['category'])
    duplicates=Counter((r['account'],r['date'],r['description'],r['amount']) for r in rows)
    results=[];seen=set();history=defaultdict(list)
    for r in sorted(rows,key=lambda x:(x['date'],x['id'])):
        rid=r['id'];rev,d=dec.get(rid,(0,{}));proof=attached[rid]
        seen.update(p['id'] for p in proof)
        flags=[];exceptions=[];tags=set(r['signals']);out=max(-r['amount'],0);advance=0
        cat=r.get('original','Unknown');reason='Imported' if 'original' in r else 'Needs evidence'
        if cat=='Unclassified' or re.fullmatch(r'C[0-9]{3}',cat):cat='Unknown'
        items=[p['items'] for p in proof if p.get('items')]
        allocations=[]
        if items and all(g==items[0] for g in items):
            allocations=items[0];cats=set(x['category'] for x in allocations)
            cat=next(iter(cats)) if len(cats)==1 else 'Split';reason='Matched items'
        elif items:exceptions.append('Conflicting item evidence')
        elif len(rules[(r['account'],r['description'])])==1 and safe_rule(r):
            cat=next(iter(rules[(r['account'],r['description'])]));reason='Approved rule'
        elif out and 'premium' in tags:cat='Insurance';reason='Statement insurance descriptor'
        elif out and tags&{'late','fee','interest'}:cat='Fees';reason='Statement charge'
        if 'category' in d:cat=d['category'];allocations=[];reason='Your correction'
        if 'repayment' in roles[rid]:allocations=[]
        if 'repayment' in roles[rid]:cat='Card payment';out=0;reason='Matched both bank rows'
        elif 'internal' in roles[rid]:cat='Own transfer';out=0;reason='Both accounts and reference agree'
        elif 'broker' in roles[rid]:cat='Broker transfer';out=0;reason='Broker flow and reference agree'
        elif 'received' in roles[rid]:cat='Reimbursement';reason='Matched repayment'
        elif 'refund' in roles[rid]:
            cat='Fee credit' if tags&{'interest','fee','late'} else 'Refund';reason='Linked original'
        elif r.get('original') in ('Transfer','Savings','Investment','Income'):
            cat=r['original'];out=0;reason='Imported non-spending movement'
        elif tags&{'wallet','transfer','payment','instalment','paynow'}:
            if d.get('purpose')=='funding':
                cat='Funding';out=0;reason='Owner confirmed funding';allocations=[]
            elif d.get('purpose')!='purchase' or r['amount']>0:
                cat='Unresolved transfer';out=None;reason='Verify purpose';allocations=[]
                exceptions.append(reason)
        elif r['amount']>0:
            if 'refund' in tags and tags&{'interest','fee','late'}:
                cat='Fee credit';reason='Posted adjustment';exceptions.append('Check fee attribution')
            elif 'refund' in tags:cat='Refund';reason='Original unverified';exceptions.append(reason)
            elif 'tax' in tags:cat='Tax credit';reason='Original payment unverified'
            elif 'original' not in r:cat='Other credit'
        for bill in proof:
            if bill['type']=='tabby' and out is not None and out>0:
                out=bill['share'];advance=bill['total']-out-received[bill['id']]
                if allocations and out!=bill['total']:allocations=[];cat=d.get('category','Unknown')
                if refund[rid]:exceptions.append('Recheck shared refund');out=advance=None
        if refund[rid] and out is not None:
            out-=refund[rid];allocations=[]
            if cat=='Split':cat='Unknown'
        if duplicates[(r['account'],r['date'],r['description'],r['amount'])]>1 and r['kind']!='historical':flags.append('Possible repeat')
        if tags&{'late','fee'} or ('interest' in tags and out):flags.append('Check fee')
        if r.get('foreign'):flags.append('Foreign currency')
        if r['kind']!='historical' and cat in ('Unknown','Tax credit'):flags.append(reason)
        hist=history[(r['account'],r['description'])]
        if r['amount']<0 and r['kind']!='historical':
            if hist and -r['amount']>=2*max(hist[-3:]):flags.append('Higher than recent charges')
            hist.append(-r['amount'])
        if d.get('expected') is True:flags=[]
        if d.get('expected') is False:flags=['Owner flagged']
        flags+=exceptions
        if allocations and any(a['category']=='Unknown' for a in allocations):
            flags.append('Unclassified items');exceptions.append('Unclassified items')
        results.append(dict(id=rid,security=len(flags)>len(exceptions),feeCharge=-r['amount'] if r['amount']<0 and tags&{'interest','late','fee'} else 0,date=r['date'],period=r['period'],bank=r['bank'],currency=r['currency'],
                       kind=r['kind'],purchase=r.get('purchase'),foreign=r.get('foreign'),amount=r['amount'],label=r['description'],category=cat,reason=reason,flags=flags,
                       revision=rev,canRemember=bool(safe_rule(r)) and not allocations,items=allocations,spend=out,
                       outstanding=advance,evidence=[p['type'] for p in proof]))
    unmatched=[{'merchant':x.get('merchant'),'type':x['type'],'date':x['date'],'currency':x['currency'],'total':x.get('total'),'share':x.get('share') if x.get('paidBy')=='other' else None}
               for x in docs.values() if x['id'] not in seen]
    return dict(rows=results[::-1],unmatched=unmatched,coverage=checks(db))
