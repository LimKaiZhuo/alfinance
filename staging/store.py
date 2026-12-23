"""Private staging adapter. Four data families; no production writes."""
import json, os, sqlite3, hashlib, subprocess, stat, shutil
from contextlib import contextmanager
from pathlib import Path
from collections import Counter,defaultdict
from datetime import date,timedelta
from statements import Check,require,token,parse,text_from_pdf

SCHEMA="""
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS sources(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, digest TEXT NOT NULL, details TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS postings(
 id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES sources(id),
 day TEXT NOT NULL, amount INTEGER NOT NULL, details TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS by_source ON postings(source);
CREATE TABLE IF NOT EXISTS links(
 id TEXT PRIMARY KEY, origin TEXT NOT NULL, target TEXT NOT NULL,
 role TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>=0), UNIQUE(origin,target,role));
CREATE TABLE IF NOT EXISTS decisions(
 id TEXT NOT NULL, revision INTEGER NOT NULL, details TEXT NOT NULL, PRIMARY KEY(id,revision));
"""
def encode(x):
    return json.dumps(x,sort_keys=True,separators=(',',':'),allow_nan=False)

def digest(x):
    return hashlib.sha256(encode(x).encode()).hexdigest()

def connect(folder):
    path=Path(folder).absolute()
    require(not path.is_symlink(),'storage symlink')
    folder=path.resolve()
    require(not any((p/'.git').is_file() or (p/'.git').is_symlink() or (p/'.git/HEAD').exists() or (p/'.git/config').exists() for p in (folder,*folder.parents)),'storage inside repository')
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    require(folder.stat().st_uid==os.getuid() and not (folder.stat().st_mode & 0o077),'private directory required')
    secret=folder/'identity'
    for f in [secret,*folder.glob('ledger.sqlite*')]:
        require(not f.is_symlink() and (not f.exists() or (f.is_file() and f.stat().st_nlink==1 and f.stat().st_uid==os.getuid())), 'unsafe storage file')
    if not secret.exists():
        require(not (folder/'ledger.sqlite').exists(),'missing local identity')
        with open(secret,'xb',opener=lambda path,flags:os.open(path,flags,0o600)) as f:f.write(os.urandom(32))
    key=secret.read_bytes()
    require(len(key)==32,'invalid local identity')
    db=sqlite3.connect(folder/'ledger.sqlite',timeout=8)
    db.row_factory=sqlite3.Row
    db.executescript(SCHEMA)
    os.chmod(folder/'ledger.sqlite',0o600)
    with write(db):
        if not sources(db,'identity'):
            require(not db.execute('select 1 from sources limit 1').fetchone(),'unbound database')
            put(db,'identity',dict(id='identity',pin=token(key,'local-ledger')))
        check_key(db,key)
        stored_baseline(db)
    return db,key

@contextmanager
def write(db):
    db.execute('BEGIN IMMEDIATE')
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise

def sources(db,kind):
    return [json.loads(r[0]) for r in db.execute('select details from sources where kind=? order by id',(kind,))]

def stored_baseline(db):
    rows=db.execute("select id,kind,digest,details from sources where id='baseline' or kind='baseline'").fetchall()
    if not rows:return None
    ident,kind,checksum,details=rows[0]
    item=json.loads(details)
    require(len(rows)==1 and ident==kind==item['id']=='baseline' and digest(item)==checksum
            and hashlib.sha256(item['text'].encode()).hexdigest()==item['digest'],'baseline changed')
    return item

def put(db,kind,x):
    d=digest(x)
    existing=db.execute('select kind,digest from sources where id=?',(x['id'],)).fetchone()
    if existing:
        require(tuple(existing)==(kind,d),'source revision requires review')
        return False
    db.execute('insert into sources values(?,?,?,?)',(x['id'],kind,d,encode(x)))
    return True

def baseline(db,raw,approved):
    """Retain the original v10 packet verbatim in one source. No copies of its rows."""
    require(len(raw)<=2*1024*1024 and hashlib.sha256(raw).hexdigest()==approved,'v10 pin mismatch')
    script="import {inspectPacket} from './src/snapshot.mjs';import fs from 'node:fs';const t=fs.readFileSync(0,'utf8');if(inspectPacket(JSON.parse(t))!==t)process.exit(1)"
    p=subprocess.run(['node','--input-type=module','-e',script],input=raw,cwd=Path(__file__).resolve().parents[1],capture_output=True,timeout=20)
    require(not p.returncode,'v10 packet failed validation')
    packet=json.loads(raw)
    with write(db):
        if not stored_baseline(db):
            require(not any(b['bank']=='UOB' for b in sources(db,'statement')),'load baseline before UOB')
        return put(db,'baseline',dict(id='baseline',digest=approved,text=raw.decode()))

def check_key(db,key):
    require(sources(db,'identity')==[dict(id='identity',pin=token(key,'local-ledger'))],'incorrect identity')

def saved_rows(db,source):
    for r in db.execute('select * from postings where source=?',(source,)):
        yield {'date':r['day'],'amount':r['amount'],**json.loads(r['details'])}

def signature(rows):
    return Counter((r['date'],r['amount'],r['ref'],r['description'],r.get('purchase'),tuple(r.get('foreign',[]))) for r in rows)

def consolidate(statements,existing=(),claimed=()):
    """Coalesce only explicitly transferred cards fully covered by a unique successor."""
    active=[];covered=[];used=set(claimed)
    available={s['id']:s for s in [*existing,*statements]}
    for old in statements:
        if not old.get('replacement'):
            active.append(old);continue
        candidates=[new for new in available.values() if new['bank']==old['bank'] and new['kind']=='card'
                    and not new.get('replacement') and new['currency']==old['currency']
                    and old['end'][:7]==new['end'][:7] and old['end']<new['end']
                    and old['opening']==new['opening'] and new['account']!=old['account']
                    and old['rows'] and all(r['ref'] for r in old['rows'] if 'purchase' in r and not set(r['signals'])&{'interest','payment','late','fee','refund'})
                    and any(r['ref'] for r in old['rows'])
                    and signature(old['rows'])<=signature(new['rows'])]
        require(len(candidates)==1,'replacement needs a unique complete successor')
        require(candidates[0]['id'] not in used,'replacement already allocated')
        used.add(candidates[0]['id'])
        covered.append((old,candidates[0]))
    return active,covered

def coverage(statements):
    groups=defaultdict(list);flags=[]
    for s in statements:groups[s['account']].append(s)
    for group in groups.values():
        group.sort(key=lambda s:s['end'])
        for a,b in zip(group,group[1:]):
            if a['end']>= (b['start'] or b['end']):flags.append((b['id'],'overlap'))
            elif b['start'] and date.fromisoformat(b['start'])-date.fromisoformat(a['end'])!=timedelta(days=1):flags.append((b['id'],'gap'))
            elif not b['start'] and (date.fromisoformat(b['end'])-date.fromisoformat(a['end'])).days>40:flags.append((b['id'],'card cycle gap'))
            elif a['closing']!=b['opening']:flags.append((b['id'],'balance discontinuity'))
    return flags

def checks(db):
    statements=sources(db,'statement')
    issues=coverage(statements)
    seen=defaultdict(set)
    for s in sorted(statements,key=lambda s:s['end']):
        sig=signature(saved_rows(db,s['id']))
        if seen[s['account']].intersection(sig):issues.append((s['id'],'possible cross-cycle duplicate'))
        seen[s['account']].update(sig)
    return issues

def ingest(db,key,statements,after=None):
    counts=Counter()
    with write(db):
        check_key(db,key)
        old={x['id']:x for x in sources(db,'statement')}
        base=stored_baseline(db)
        existing=[dict(s,rows=list(saved_rows(db,s['id']))) for s in old.values() if s['kind']=='card']
        prior={s['id']:s for s in sources(db,'superseded')}
        pending={}
        for s in statements:
            if s['id'] in prior:
                require(prior[s['id']]['digest']==s['digest'],'replacement revision')
                continue
            require(s['id'] not in pending or pending[s['id']]==s,'conflicting revisions')
            pending[s['id']]=s
        active,covered=consolidate(list(pending.values()),existing,[r['successor'] for r in prior.values()])
        for s in active:
            meta={k:v for k,v in s.items() if k!='rows'}
            require(meta['opening']+sum(r['amount'] for r in s['rows'])==meta['closing'],'ledger mismatch')
            if s['id'] in old:
                require(old[s['id']]==meta,'reissued statement requires comparison')
                counts['duplicate']+=1
                continue
            if base and s['bank']=='UOB':
                # No inferred alias joins across the anonymised historical snapshot.
                raise Check('UOB requires verified historical account mapping')
            require(not any(x['account']==s['account'] and
                (s['end'][:7]==x['end'][:7] if s['kind']=='card' else
                x['end']>=s['start'] and s['end']>=x['start']) for x in old.values()),'overlapping account cycles')
            old[s['id']]=meta
            put(db,'statement',meta)
            for r in s['rows']:
                data={k:v for k,v in r.items() if k not in ('id','amount','date')}
                db.execute('insert into postings values(?,?,?,?,?)',(r['id'],s['id'],r['date'],r['amount'],encode(data)))
            counts['statements']+=1;counts['postings']+=len(s['rows'])
        for a,b in covered:
            ref=dict(id=a['id'],digest=a['digest'],successor=b['id'],coveredRows=len(a['rows']))
            if put(db,'superseded',ref):counts['covered']+=len(a['rows'])
        if after:after(db)
        flags=checks(db)
        if flags:counts['coverageWarnings']=len(flags)
    return dict(counts)

def batch(db,key,files,after=None):
    statements=[];exceptions=[]
    for name,raw in files:
        try:
            content=text_from_pdf(raw) if name.lower().endswith('.pdf') else raw.decode('utf8')
            statements+=parse(content,key)
        except (Check,UnicodeError) as e:
            exceptions.append({'id':token(key,hashlib.sha256(raw).hexdigest()),'reason':str(e) if isinstance(e,Check) else 'encoding'})
    result=ingest(db,key,statements,after)
    result['exceptions']=exceptions
    return result
