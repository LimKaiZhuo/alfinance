"""Private session -> validated bank sources for the owner's Site. Never adds to v10."""
from pathlib import Path
import hashlib, json, os, sys, re
from store import consolidate, encode
from statements import parse, token, require
from controls import audit, read_verified

def package(key, texts, pin, known):
    require(len(key)==32 and re.fullmatch('[0-9a-f]{64}',pin),'private source identity')
    sources={}
    for text in texts:
        sections=read_verified(text,key) if isinstance(text,bytes) else parse(text,key)
        for source in sections:
            require(sources.get(source['id'],source)==source,'statement conflict')
            sources[source['id']]=source
    require(not audit(list(sources.values()))["quarantinedAccounts"],"source continuity hold")
    current,covered=consolidate(list(sources.values()))
    # The server needs both sections to verify a transferred balance.
    current = [*current, *(old for old, successor in covered)]
    for source in current:
        if source['bank']=='UOB' and source['kind']=='deposit':
            require(source['account'] in known,'verify UOB deposit identity')
            source['history']=known[source['account']]
        for r in source['rows']:
            # Never hand names, phone numbers, remittance messages or account IDs
            # to the hosted dashboard. Keep only short merchant descriptors.
            if source['kind']=='deposit':
                r['description']=next((label for tag,label in (
                    ('tax','Tax authority'),('wallet','Wallet activity'),('payment','Card or GIRO payment'),
                    ('paynow','PayNow'),('transfer','Bank transfer'),('interest','Interest')
                ) if tag in r['signals']),'Bank posting')
            else:
                r['description']=re.sub(r'\d{4,}','',r['description']).strip() or 'Card posting'
    return dict(schema=1,issuer=token(key,'issuer',pin),snapshot=pin,statements=current,
                excluded=0)

def identity(folder):
    path=folder/'identity'
    require(not path.is_symlink() and path.is_file() and path.stat().st_nlink==1,'identity')
    return path.read_bytes()

def create(folder,texts,output,claims=None):
    folder=Path(folder).resolve()
    require(not any((p/'.git').exists() for p in [folder,*folder.parents]),'outside source control only')
    require(re.fullmatch('[a-zA-Z0-9_-]{1,60}[.]afbatch',output),'batch name')
    proof=json.loads((folder/'intake.private.json').read_text())
    key=identity(folder)
    require(token(key,'issuer',proof['digest'])==proof['issuer'],'unknown intake identity')
    if claims is None:
        data=package(key,texts,proof['digest'],proof['verifiedAliases'])
    else:
        import sqlite3
        from finance import evidence
        from store import SCHEMA,sources
        require(isinstance(claims,list) and 0<len(claims)<=1000,'evidence list')
        db=sqlite3.connect(':memory:')
        try:
            db.executescript(SCHEMA)
            for claim in claims:
                evidence(db,key,claim)
            data=dict(schema=1,snapshot=proof['digest'],issuer=proof['issuer'],evidence=sources(db,'evidence'))
        finally:db.close()
    raw=json.dumps(data,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
    require(0<len(raw)<1500000 and (data.get('evidence') or data.get('statements')),'batch size')
    with open(folder/output,'xb',opener=lambda p,f:os.open(p,f,0o600)) as f:f.write(raw)
    if claims is not None:return len(data['evidence']),0,0
    return (sum(not s.get('replacement') for s in data['statements']),
            sum(len(s['rows']) for s in data['statements'] if not s.get('replacement')),
            sum(len(s['rows']) for s in data['statements'] if s.get('replacement')))

if __name__=='__main__':
    try:
        folder,dest,*files=sys.argv[1:]
        def read(path):
            if path.suffix.lower()=='.pdf':
                require(path.stat().st_size<=16000000,'file size')
                import logging
                logging.getLogger('pypdf').setLevel(logging.ERROR)
                return path.read_bytes()
            require(path.suffix.lower()=='.txt','statement type')
            return path.read_text(encoding='utf8')
        if files==['-']:
            from app import json_safe
            blob=sys.stdin.buffer.read(1500001)
            require(len(blob)<=1500000,'evidence size')
            print('Evidence included',create(folder,[],dest,json_safe(blob))[0])
        else:
            print('Sections, active postings, excluded replacement postings',create(folder,(read(Path(p)) for p in files),dest))
    except Exception:
        sys.exit('Held. Check original document controls, account mapping, reader and destination.')
