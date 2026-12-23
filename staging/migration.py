"""Offline owner-side preflight. No network, upload, or live update entry point."""
import hashlib, tempfile, sqlite3, os, json
from pathlib import Path
from collections import Counter
from store import baseline,connect,sources,checks,require,write,encode
from finance import movements,baseline_data

def preflight(db,raw,pin,aliases):
    # Validate the original canonical bytes using the v10 validator in a disposable database.
    with tempfile.TemporaryDirectory() as folder:
        tmp,key=connect(folder)
        try:
            baseline(tmp,raw,pin)
            packet=baseline_data(tmp)
            require(hashlib.sha256(sources(tmp,'baseline')[0]['text'].encode()).hexdigest()==pin,'baseline changed')
        finally:tmp.close()
    stored=sources(db,'baseline')
    if stored:require(stored[0]['text'].encode()==raw and stored[0]['digest']==pin,'different stored baseline')
    accounts={a['alias']:a for a in packet['accounts']}
    old=Counter((r['alias'],r['date'],r['amount']) for r in packet['rows'])
    staged={s['account'] for s in sources(db,'statement') if s['bank']=='UOB'}
    require(isinstance(aliases,dict) and set(aliases)<=staged and set(aliases.values())<=set(accounts),'unverified mapping')
    comparisons=Counter()
    for r in movements(db):
        if r['bank']!='UOB' or r['kind']=='historical':continue
        alias=aliases.get(r['account'])
        if not alias:comparisons['unmapped']+=1;continue
        account=accounts[alias]
        if account['coverageStart']<=r['date']<=account['coverageEnd']:
            ref=alias,r['date'],r['amount']
            if old[ref]:
                old[ref]-=1;comparisons['overlap_candidates']+=1
            else:comparisons['disputed']+=1
        else:comparisons['outside_history']+=1
    return dict(historicalRows=len(packet['rows']),positions=len(packet['positions'])+len(packet.get('tiger',{}).get('positions',[])),
                unchanged=True if stored else None,coverageWarnings=len(checks(db)),unmappedAccounts=len(staged-set(aliases)),
                counts=dict(comparisons),liveWrite=False)

def backup(db,folder,output):
    """Snapshot to a fresh private folder. Verify the saved copy by opening and checking every table."""
    root=Path(output).absolute()
    require(not root.exists() and not root.is_symlink(),'choose a new backup path')
    root=root.resolve()
    require(not any((p/'.git').is_file() or (p/'.git').is_symlink() or (p/'.git/HEAD').exists() or (p/'.git/config').exists() for p in root.parents),'backup inside repository')
    root.mkdir(mode=0o700,parents=False)
    (root/'identity').write_bytes((Path(folder)/'identity').read_bytes())
    saved=sqlite3.connect(root/'ledger.sqlite')
    try:db.backup(saved)
    finally:saved.close()
    restored,key=connect(root)
    try:
        require(restored.execute('pragma integrity_check').fetchone()[0]=='ok','integrity')
        require(not restored.execute('pragma foreign_key_check').fetchall(),'broken links')
        counts={}
        for name in ('sources','postings','links','decisions'):
            rows=lambda c:[tuple(x) for x in c.execute('select * from '+name+' order by 1,2')]
            source=rows(db)
            require(rows(restored)==source,'snapshot mismatch')
            counts[name]=len(source)
        return counts
    finally:restored.close()
