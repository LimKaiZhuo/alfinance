"""Fail-closed extraction of posted facts. Inputs stay local; errors contain no row text."""
from __future__ import annotations
import calendar, datetime as dt, hashlib, hmac, io, re, subprocess
from collections import defaultdict, deque
from decimal import Decimal

class Check(ValueError): pass

def require(ok, message):
    if not ok: raise Check(message)

def token(key, *values):
    return hmac.digest(key, '\0'.join(map(str,values)).encode(), 'sha256').hex()[:32]

MONEY=r'(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?:-| OD)?'
NUM=re.compile(r'(?<![\w.])'+MONEY+r'(?![\w.])')
DATE=r'\d{1,2} [A-Za-z]{3} \d{4}'
def cents(s):
    require(re.fullmatch(MONEY,s),'amount format')
    return int(Decimal(s.replace(',','').rstrip('- OD'))*100)*(-1 if s.endswith(('-','OD')) else 1)

def day(s):
    return dt.datetime.strptime(s,'%d %b %Y').date()

def dated(s,end):
    if '/' in s: return dt.datetime.strptime(s,'%d/%m/%Y').date()
    year=end.year-(dt.datetime.strptime(s.split()[1],'%b').month>end.month)
    return day(f'{s} {year}')

def text_from_pdf(raw):
    require(raw.startswith(b'%PDF-') and len(raw)<=16_000_000,'invalid PDF')
    try:
        r=subprocess.run(['pdftotext','-raw','-enc','UTF-8','-','-'],input=raw,capture_output=True,timeout=25)
        require(r.returncode==0 and 0<len(r.stdout)<=4_000_000,'unreadable PDF')
        return r.stdout.decode('utf8')
    except (OSError,subprocess.TimeoutExpired,UnicodeError) as e: raise Check('PDF reader unavailable') from e

def clean(label):
    # Keep transaction descriptors only; redact reference and account numbers.
    if re.search(r'(?i)\b(?:from|to|payee|sender)\s*:',label):return 'Private transfer'
    label=re.sub(r'(?<!\d)(?:\d[ -]?){6,}(?!\d)|\b\w*\d{5,}\w*\b', '…',label)
    return re.sub(r'[^\w .&/()+*·…-]', '',label)[:80].strip()

def source(key,bank,kind,account,ccy,start,end,opening,closing,rows,raw,extra=None):
    account=account.replace('-','')
    require(account.isdigit() and 7<=len(account)<=18,'invalid account')
    alias=token(key,bank,kind,account,ccy)
    require(opening+sum(r['amount'] for r in rows)==closing,'statement balance mismatch')
    cycle=token(key,alias,start,end)
    seen=defaultdict(int)
    for r in rows:
        if kind=='card':
            require(0<=(end-dt.date.fromisoformat(r['date'])).days<=45,'card cycle date')
            require(-1<=(dt.date.fromisoformat(r['date'])-dt.date.fromisoformat(r['purchase'])).days<=120,'purchase date')
        require(r['date']<=end.isoformat() and (kind=='card' or r['date']>=(start-dt.timedelta(days=7 if bank=='DBS' else 0)).isoformat()),'posting outside period')
        base=token(key,cycle,r['date'],r['amount'],r['ref'],r['description'])
        seen[base]+=1
        r['id']=token(key,base,seen[base])
    return dict(id=cycle,bank=bank,kind=kind,account=alias,currency=ccy,
                start=start.isoformat() if start else None,end=end.isoformat(),opening=opening,closing=closing,
                rows=rows,digest=hashlib.sha256(raw.encode()).hexdigest(),**(extra or {}))

def row(key,date,amount,label,lines):
    detail=' '.join(lines)
    reference=re.search(r'(?:REF(?:ERENCE)?\s*(?:NO\.?)?\s*:?\s*|PAYNOW\s+)([A-Z0-9-]{6,})\b',detail,re.I)
    # Only preserve a keyed match token, never a payer name or identifier.
    if reference and not any(c.isdigit() for c in reference[1]):reference=None
    signals=[]
    for name,pattern in [
        ('tax',r'\bIRAS\b|INLAND REVENUE'),('paynow',r'PAYNOW'),('wallet',r'PAYLAH|GRABPAY|SHOPEEPAY'),
        ('instalment',r'PAYLATER|INSTALMENT|INSTALLMENT'),('payment',r'GIRO PAYMENT|PAYMT THRU|UOB CARDS|CARD PAYMENT'),
        ('cardPayment',r'UOB CARDS|CREDIT CARD PAYMENT|PAYMT THRU'),('interest',r'\bINTERESTS?\b'),('late',r'LATE (?:CHARGE|FEE)'),('fee',r'SERVICE CHARGE|SERVICE FEE|ANNUAL FEE'),
        ('refund',r'REFUND|REVERSAL|WAIVER|^CR (INTEREST|LATE)'),('premium',r'\bINSURANCE\b'),
        ('transfer',r'FUND TRANSFER|BALANCE TRANSFER|TRANSFER (?:TO|FROM)')]:
        if re.search(pattern,detail,re.I):signals.append(name)
    return dict(date=date.isoformat(),amount=amount,description=clean(label),
                ref=token(key,reference[1]) if reference else '',signals=signals)

def amounts(lines):
    # The text connector may flatten the withdrawal/deposit columns.
    seq=[]
    for line in lines:
        if re.fullmatch(r'(?:'+MONEY+r'\s*){1,2}',line):
            seq += NUM.findall(line)
        elif not seq:
            m=re.search(r'\s('+MONEY+r')(?:\s+('+MONEY+r'))?$',line)
            if m:seq += [v for v in m.groups() if v]
    require(1<=len(seq)<=2,'amount columns')
    return list(map(cents,seq))

def resolve(group,delta):
    # Infer signs only if the printed running balance admits exactly one assignment.
    require(len(group)<=20,'missing running balances')
    states={0:()}
    for value,direction in group:
        new={}
        for total,prefix in states.items():
            for n in ((value*direction,) if direction else (value,-value)):
                v=total+n
                new[v]=None if v in new or prefix is None else prefix+(n,)
        states=new
        require(len(states)<150000,'ambiguous batch')
    require(delta in states,'running balance mismatch')
    require(states[delta] is not None,'ambiguous directions')
    return states[delta]

def _printed_directions(words):
    # Recognise only the verified DBS layout, never infer a column by ordering.
    headers = [w['top'] for w in words if w['text']=='Withdrawal' and 370<w['x1']<381
               and any(t['text']=='Deposit' and abs(t['top']-w['top'])<2 and 470<t['x1']<481 for t in words)
               and any(t['text']=='Date' and abs(t['top']-w['top'])<2 and t['x0']<55 for t in words)]
    if not headers:return
    top=min(headers)
    for w in words:
        if w['top']<=top or not re.fullmatch(MONEY,w['text']):continue
        side=-1 if abs(w['x1']-371)<3 else 1 if abs(w['x1']-470)<3 else 0
        if not side:continue
        line=[t for t in words if abs(t['top']-w['top'])<=2]
        stamp=' '.join(t['text'] for t in line if 40<t['x0']<95)
        if not re.fullmatch(r'(?:\d{1,2} [A-Za-z]{3}|\d{2}/\d{2}/\d{4})',stamp):
            if any(t['text']=='Total' for t in line):continue
            raise Check('missing printed transaction date')
        value=cents(w['text'])
        if value:yield stamp,abs(value),side*(1 if value>0 else -1)

def _align_columns(columns,end,batch,delta):
    marks=[]
    for date,_,value in batch:
        require(columns,'missing printed movement')
        printed,amount,sign=columns.popleft()
        require(amount==value and dated(printed,end)==date,'printed sequence mismatch')
        marks.append((amount,sign))
    return resolve(marks,delta)

def read_verified(raw,key):
    """Read an original PDF in memory. Verified with pypdf 6.21.4 / pdfplumber 0.11.9.

    Returns private parse() sections. Use the same preparation key throughout.
    Only ambiguous DBS directions can trigger the geometry pass. Recheck the
    whole document in sequence, including all running balances and totals.
    """
    require(isinstance(raw,bytes) and raw.startswith(b'%PDF-') and len(raw)<=16_000_000,'invalid PDF')
    try:
        from pypdf import PdfReader
        reader=PdfReader(io.BytesIO(raw))
        text='\n'.join(page.extract_text() for page in reader.pages)
        require(0<len(text)<=4_000_000,'invalid PDF text')
        try:return parse(text,key)
        except Check as error:
            if str(error)!='ambiguous directions' or 'DBS' not in text:raise
        import pdfplumber
        columns=deque()
        with pdfplumber.open(io.BytesIO(raw)) as pdf:
            for page in pdf.pages:
                columns.extend(_printed_directions(page.extract_words()))
        sections=_parse(text,key,columns)
        require(not columns,'unused printed movements')
        return sections
    except Check:raise
    except ImportError:raise Check('PDF reader unavailable') from None
    except Exception:raise Check('unreadable PDF') from None

def deposit_rows(key,lines,end,opening,closing,totals,bank,columns=None):
    events=[]
    for l in lines:
        pattern=r'^(\d\d/\d\d/\d{4}|\d{1,2} [A-Z][a-z]{2})\s+(.+)$'
        m=re.match(pattern,l)
        if m and not re.match(r'^\d{4}\b',m[2]):
            events.append((dated(m[1],end),[m[2]]))
        elif re.fullmatch(r'\d\d/\d\d/\d{4}|\d{1,2} [A-Za-z]{3}',l):
            raise Check('detached transaction date')
        elif events and not re.fullmatch('[0-9 ]+',l):events[-1][1].append(l)
        elif not events and NUM.search(l):raise Check('unattributed balance')
    rows=[];running=opening;batch=[];reversal=0
    for date,items in events:
        vals=amounts(items)
        if vals==[0] and running==0 and not batch:continue
        if vals==[0,running] and not batch:continue
        if vals[0]<0:reversal-=vals[0]
        vals[0]=abs(vals[0])
        require(vals[0]>0,'invalid movement')
        batch.append((date,items,vals[0]))
        if len(vals)==2:
            if columns is not None:
                assignment=_align_columns(columns,end,batch,vals[1]-running)
            else:
                def hint(parts):
                    # DBS text only. Constrain ambiguous equal movements by explicit bank direction.
                    for part in parts:
                        if re.match(r'^(?:INCOMING PAYNOW|.* FROM PAYLAH!)',part):return 1
                        if re.match(r'^(?:OUTGOING PAYNOW|.* TO PAYLAH!)',part):return -1
                    return 0
                group=[(a[2],0) for a in batch]
                try:assignment=resolve(group,vals[1]-running)
                except Check as e:
                    if str(e)!='ambiguous directions' or bank!='DBS':raise
                    assignment=resolve([(a[2],hint(a[1])) for a in batch],vals[1]-running)
            for (d,parts,_),amount in zip(batch,assignment):
                desc=re.sub(r'\s+'+MONEY+r'(?:\s+'+MONEY+r')?$','',parts[0])
                rows.append(row(key,d,amount,desc,parts))
            running=vals[1];batch=[]
    require(not batch and running==closing,'incomplete running balance')
    require(totals is None or [sum(-r['amount'] for r in rows if r['amount']<0)-reversal,sum(r['amount'] for r in rows if r['amount']>0)-reversal]==totals,'printed debit/credit mismatch')
    return rows

def dbs(text,lines,key,columns=None):
    stamp=re.search(r'(?:Account Summary as at|ACCOUNT DETAILS \| As at) ('+DATE+r')',text,re.I)
    require(stamp,'missing consolidated statement date')
    end=day(stamp[1]);start=end.replace(day=1)
    require(end.day==calendar.monthrange(end.year,end.month)[1],'non-monthly period')
    currencies={'SINGAPORE DOLLAR':'SGD','SWEDISH KRONER':'SEK','NORWEGIAN KRONER':'NOK'}
    acc=ccy=None;parts={};out=[];opened=None
    for j,l in enumerate(lines):
        m=re.search(r'Account No\.\s*([0-9-]{7,})$',l)
        if m:acc=m[1];ccy='SGD'
        if l.startswith('CURRENCY: '): ccy=currencies.get(l[10:])
        if l.startswith('Balance Brought Forward'):
            require(opened is None and acc and ccy,'unrecognised account section')
            if (acc,ccy) not in parts: parts[acc,ccy]=[None,None,[]]
            item=parts[acc,ccy]
            b=cents(NUM.findall(l)[-1])
            if item[0] is None:item[0]=b
            else:require(item[1]==b,'page opening mismatch')
            opened=(j,acc,ccy)
        if re.match(r'^(?:Total )?Balance Carried Forward',l):
            require(opened is not None,'missing opening balance')
            k,acct,cur=opened;opened=None
            nums=[cents(x) for x in NUM.findall(l)]
            require(nums,'missing closing balance')
            item=parts[acct,cur];item[1]=nums[-1]
            old=lines[j-1].startswith('Total ')
            item[2].extend(lines[k+1:j-int(old)])
            if not old and not l.startswith("Total "):continue
            totals=[cents(x) for x in NUM.findall(lines[j-1])] if old else nums[:-1]
            if not totals:
                require(any('Supplementary Retirement Scheme Account Account No.' in x and acct in x for x in lines[:k]),'missing control pair')
                require(not item[2] or (len(item[2])==1 and ' CONTRIBUTION ' in item[2][0]),'retirement controls')
            entries=deposit_rows(key,item[2],end,item[0],item[1],totals or None,'DBS',columns)
            out.append(source(key,'DBS','deposit',acct,cur,start,end,item[0],item[1],entries,text))
            del parts[acct,cur]
    require(out and opened is None and not parts,'incomplete statement sections')
    return out

def uob_account(text,lines,key):
    stamp=re.search(r'Period: ('+DATE+r') to ('+DATE+r')',text)
    require(stamp,'missing period')
    start,end=map(day,stamp.groups())
    require(start<=end,'period order')
    account=re.search(r'One Account (\d[\d-]{7,})',text,re.I)
    require(account,'unsupported account')
    # Only omit fully inactive, zero-valued foreign currency pockets.
    for idx in [k for k,l in enumerate(lines) if 'BALANCE B/F' in l][1:]:
        require(lines[idx-1] in {'AUD','CAD','CHF','CNH','EUR','GBP','HKD','JPY','NZD','USD'}
                and lines[idx].endswith('BALANCE B/F 0.00')
                and re.match(r'^Total 0\.00(?: |$)',lines[idx+1])
                and NUM.findall(lines[idx+1])==['0.00'],'additional active account')
    i=next(k for k,l in enumerate(lines) if 'BALANCE B/F' in l)
    opening=cents(NUM.findall(lines[i])[-1])
    j=next(k for k,l in enumerate(lines[i+1:],i+1) if l.startswith('Total '))
    totals=list(map(cents,NUM.findall(lines[j])))
    require(len(totals)==3,'deposit control totals')
    body=[];skip=False
    for l in lines[i+1:j]:
        if 'Please note' in l or re.match('Page ',l):
            prefix=l.split('Please note')[0].strip()
            if prefix and not skip and not prefix.startswith('Page '):body.append(prefix)
            skip=True
        if skip:
            if l=='Balance':skip=False
            continue
        body.append(l)
    rows=deposit_rows(key,body,end,opening,totals[2],totals[:2],'UOB')
    return [source(key,'UOB','deposit',account[1],'SGD',start,end,opening,totals[2],rows,text)]

def uob_card(text,lines,key):
    end=day(re.search(r'Statement Date ('+DATE+r')',text)[1])
    require(all(sum(l.startswith(prefix) for l in lines)==1 for prefix in
                ['PREVIOUS BALANCE ','SUB TOTAL ','TOTAL BALANCE FOR ']),'multiple or incomplete card sections')
    account=re.search(r'(?:\d{4}-){3}\d{4}',text)[0]
    require(len(set(re.findall(r'(?:\d{4}-){3}\d{4}',text)))==1,'multiple cards')
    i=next(k for k,l in enumerate(lines) if l.startswith('PREVIOUS BALANCE '))
    j=next(k for k,l in enumerate(lines) if l.startswith('SUB TOTAL '))
    def liability(l):return cents(NUM.findall(l)[-1])*(1 if l.endswith(' CR') else -1)
    opening=liability(lines[i]);closing=liability(lines[j+1])
    require(lines[j+1].startswith('TOTAL BALANCE FOR ') and closing==liability(lines[j]),'card controls')
    rows=[];block=[]
    for line in lines[i+1:j]:
        m=re.match(r'^(\d{2} [A-Z]{3}) (\d{2} [A-Z]{3}) (.+)',line)
        if m:
            require(not block,'missing billed amount')
            post,transaction=dated(m[1],end),dated(m[2],end)
            block=[m[3]]
        elif block:block.append(line)
        if not block:continue
        if (m and re.search(r'\s'+MONEY+r'(?: CR)?$',line)) or re.fullmatch(MONEY+r'(?: CR)?',line):
            label=re.sub(r'\s+'+MONEY+r'(?: CR)?$','',block[0])
            event=row(key,post,liability(line),label,block)
            event['purchase']=transaction.isoformat()
            for part in block[1:-1]:
                fx=re.fullmatch(r'([A-Z]{3}) ('+MONEY+r')',part)
                if fx:event['foreign']=[fx[1],fx[2]]
            rows.append(event);block=[]
    require(not block and rows and len(rows)==sum(bool(re.match(r'^\d{2} [A-Z]{3} \d{2} [A-Z]{3} ',l)) for l in lines),'incomplete card statement')
    return [source(key,'UOB','card',account,'SGD',None,end,opening,closing,rows,text,
                  {'replacement':bool(re.search('TRANSFERRED TO THE NEW CARD ACCOUNT|TRANSFERRED TO YOUR NEW CARD ACCOUNT',text))})]

def parse(text,key):
    return _parse(text,key,None)

def _parse(text,key,columns):
    text=re.sub(r'(?<!\n)(Page \d+ of \d+)',r'\n\1',text.replace('\r','').replace('\f','\n'))
    lines=[' '.join(l.split()) for l in text.splitlines() if l.strip()]
    text='\n'.join(lines)
    pages=[(int(x),int(y)) for x,y in re.findall(r'Page (\d+) of (\d+)',text)]
    card='Credit Card(s) Statement' in text
    require(pages,'missing pagination')
    last=pages[-1][1]
    # Some card statements end page numbering before the remittance slip.
    if card and pages[-1][0]==last-1 and 'End of Transaction' in text and re.search(r'^TOTAL [0-9,.]+ [0-9,.]+$',text,re.M):
        last-=1
        pages=[(i,n-1) for i,n in pages]
    require(pages==[(i,last) for i in range(2 if card and pages[0][0]==2 else 1,last+1)],'missing page')
    try:
        if card and 'UOB' in text:out=uob_card(text,lines,key)
        elif 'Statement of Account' in text and 'UOB' in text:out=uob_account(text,lines,key)
        elif 'DBS' in text:out=dbs(text,lines,key,columns)
        else:raise Check('unrecognised format')
        require(len(set(x['id'] for x in out))==len(out),'duplicate account section')
        return out
    except Check:raise
    except (IndexError,StopIteration,TypeError,ValueError) as e:raise Check('unexpected statement layout') from e
