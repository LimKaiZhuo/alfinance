"""Offline owner-side preflight. No network, upload, or live update entry point."""
import hashlib, tempfile, sqlite3, os, json
from pathlib import Path
from collections import Counter
from store import baseline,connect,sources,checks,require,stored_baseline
from finance import movements,baseline_data

def preflight(db,raw,pin,aliases):
    # Validate the original canonical bytes using the v10 validator in a disposable database.
    with tempfile.TemporaryDirectory() as folder:
        tmp,key=connect(folder)
        try:
            baseline(tmp,raw,pin)
            packet=baseline_data(tmp)
        finally:tmp.close()
    stored=stored_baseline(db)
    if stored:require(stored['text'].encode()==raw and stored['digest']==pin,'different stored baseline')
    accounts={a['alias']:a for a in packet['accounts']}
    old=Counter((r['alias'],r['date'],r['amount']) for r in packet['rows'])
    statements=[s for s in sources(db,'statement') if s['bank']=='UOB']
    staged={s['account'] for s in statements}
    require(isinstance(aliases,dict) and set(aliases)<=staged and all(isinstance(a,str) and a in accounts for a in aliases.values())
            and len(set(aliases.values()))==len(aliases),'unverified mapping')
    comparisons=Counter()
    periods={alias:[] for alias in accounts}
    for s in statements:
        alias=aliases.get(s['account'])
        if alias is None:continue
        a=accounts[alias]
        require(s['kind']=='deposit' and s['currency']==a['currency'] and s['start'],'not a matching deposit')
        start,end=s['start'],s['end']
        periods[alias].append((start,end))
        # Only compare boundaries that can be reconstructed from the approved coverage.
        if a['coverageStart']<=start<=a['coverageEnd']:
            opening=a['opening']+sum(v*n for (k,d,v),n in old.items() if k==alias and d<start)
            if opening!=s['opening']:comparisons['opening_mismatch']+=1
        if a['coverageStart']<=end<=a['coverageEnd']:
            closing=a['opening']+sum(v*n for (k,d,v),n in old.items() if k==alias and d<=end)
            if closing!=s['closing']:comparisons['closing_mismatch']+=1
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
    for (alias,day,_),count in old.items():
        if count:
            covered=any(start<=day<=end for start,end in periods[alias])
            comparisons['missing_in_statement' if covered else 'history_uncovered']+=count
    incomplete=sum(not spans or min(spans)[0]>accounts[alias]['coverageStart'] or
                   max(end for _,end in spans)<accounts[alias]['coverageEnd'] for alias,spans in periods.items())
    # Cards have no corresponding v10 deposit alias. Keep the original aggregate
    # counts for compatibility, but never tell the owner to map a card as a deposit.
    deposits={s['account'] for s in statements if s['kind']=='deposit'}
    issues=checks(db)
    mapped_ids={s['id'] for s in statements if s['account'] in aliases}
    holds=[]
    if deposits-set(aliases) or set(accounts)-set(aliases.values()):
        holds.append('deposit_mapping_incomplete')
    if incomplete or comparisons['history_uncovered']:
        holds.append('history_coverage_incomplete')
    if any(sid in mapped_ids for sid,_ in issues):
        holds.append('deposit_cycle_warning')
    for reason in ('opening_mismatch','closing_mismatch','missing_in_statement','disputed'):
        if comparisons[reason]:holds.append(reason)
    comparison=dict(unmappedDeposits=len(deposits-set(aliases)),
                    historicalAliasesWithoutDeposit=len(set(accounts)-set(aliases.values())),
                    separateCardAccounts=len({s['account'] for s in statements if s['kind']=='card'}),
                    holds=holds,scope='deposit_overlap_only')
    return dict(depositComparison=comparison,historicalRows=len(packet['rows']),positions=len(packet['positions'])+len(packet.get('tiger',{}).get('positions',[])),
                incompleteHistoryBounds=incomplete,
                unchanged=True if stored else None,coverageWarnings=len(issues),unmappedAccounts=len(staged-set(aliases)),
                counts=dict(comparisons),liveWrite=False)

def backup(db,folder,output):
    """Snapshot to a fresh private folder. Verify the saved copy by opening and checking every table."""
    stored_baseline(db)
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

def replica_check(db,folder,manifest):
    """Check a consistent, private SQLite export. Never issue writes to the v10 copy."""
    import re
    require(set(manifest)=={'owner','digest','aliases'} and all(
        re.fullmatch('[a-f0-9]{64}',manifest[k]) for k in ('owner','digest')),'replica pins')
    owner,pin=manifest['owner'],manifest['digest']
    original=Path(folder).resolve()/'v10.private.sqlite'
    require(original.is_file() and not original.is_symlink() and original.stat().st_nlink==1 and
            original.stat().st_uid==os.getuid() and not original.stat().st_mode & 0o077,'private replica required')
    require(not list(original.parent.glob(original.name+'-*')),'closed, standalone replica required')
    from contextlib import closing
    with closing(sqlite3.connect(original.as_uri()+'?mode=ro&immutable=1',uri=True)) as other:
        other.execute('pragma trusted_schema=off')
        other.execute('pragma query_only=on')
        require(other.execute('pragma integrity_check').fetchone()==('ok',),'damaged replica')
        active=other.execute('select digest from personal_imports where owner_hash=? and rolled_back_at is null',(owner,)).fetchall()
        require(active==[(pin,)],'owner or active snapshot mismatch')
        parts=other.execute('select part,content from personal_chunks where owner_hash=? and digest=? order by part',(owner,pin)).fetchall()
        require(parts and all(i==n and 0<len(chunk)<=64000 for n,(i,chunk) in enumerate(parts)),'missing chunks')
        raw=''.join(chunk for _,chunk in parts).encode()
        summary=preflight(db,raw,pin,manifest['aliases'])
        ids={r['id'] for r in json.loads(raw)['rows']}
        refs=other.execute('select row_id,image_hash,file_id from evidence_links where owner_hash=? and snapshot=?',(owner,pin)).fetchall()
        require(all(row in ids and re.fullmatch('[a-f0-9]{64}',image) and
            re.fullmatch('[a-zA-Z0-9_-]{20,100}',file) for row,image,file in refs),'broken evidence reference')
        return dict(summary,verifiedReferences=len(refs),ownerPinned=True,filesFetched=False)
