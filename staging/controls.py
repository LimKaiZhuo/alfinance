"""Read-only, private controls for an offline batch. No storage or network I/O.

With staging on sys.path, call read_verified(pdf_bytes, preparation_key) for
each PDF. Pass every returned section, including replaced cards, to audit().
Only counts are aggregate. Keep every other result under owner-only controls.
"""
from collections import defaultdict
from datetime import date

from statements import read_verified, require
from store import consolidate


def _totals(sections):
    amounts = [r['amount'] for s in sections for r in s['rows']]
    return dict(postings=len(amounts), debitsMinor=-sum(v for v in amounts if v < 0),
                creditsMinor=sum(v for v in amounts if v > 0), netMinor=sum(amounts))


def audit(statements):
    """Check already parsed sections from one preparation identity, without edits.

    counts.postings and account amounts exclude only proven replacement copies.
    eligibleIds and quarantinedIds partition *all* sections for intact replay.
    A gap alone prevents claims of continuous coverage. Overlap or nonzero
    deltaMinor (next opening minus prior closing in native units) holds the
    account, every account sharing a source digest, and linked replacements.
    The closure prevents partial PDF imports that would block later replay.
    A difference across a gap
    is unexplained net change, not evidence of a specific missing posting.

    Duplicate IDs, corrupt internal totals or ambiguous replacements stop the
    entire audit. The result is not authorization to import. The caller still
    checks historical boundaries, identity, provenance and cross-cycle replicas.
    """
    require(statements, 'missing sections')
    groups = defaultdict(list)
    seen = set()
    for s in statements:
        require(s['id'] not in seen, 'duplicate section')
        seen.add(s['id'])
        require(all(type(n) is int for n in (s['opening'], s['closing'])) and
                all(type(r['amount']) is int for r in s['rows']), 'invalid minor units')
        require(s['opening'] + sum(r['amount'] for r in s['rows']) == s['closing'],
                'statement balance mismatch')
        require(s['kind'] == 'card' or not s.get('replacement'), 'invalid replacement')
        groups[s['account']].append(s)
    active, covered = consolidate(statements)
    issues, accounts, held = [], [], set()
    gaps = discontinuities = overlaps = 0
    for account, sections in sorted(groups.items()):
        sections.sort(key=lambda s: (s['end'], s['id']))
        first = sections[0]
        identity = {k: first[k] for k in ('account', 'bank', 'kind', 'currency')}
        require(all(all(s[k] == v for k, v in identity.items()) for s in sections),
                'inconsistent account identity')
        card = first['kind'] == 'card'
        accounts.append(dict(**identity, sections=len(sections),
                             **_totals(s for s in sections if not s.get('replacement'))))
        for a, b in zip(sections, sections[1:]):
            previous = date.fromisoformat(a['end'])
            following = date.fromisoformat(b['end'] if card else b['start'])
            days = (following - previous).days
            overlap = a['end'][:7] == b['end'][:7] if card else days <= 0
            gap = days > (40 if card else 1)
            delta = b['opening'] - a['closing']
            if not (gap or overlap or delta):
                continue
            if overlap or delta:
                held.add(account)
            gaps += gap
            overlaps += overlap
            discontinuities += bool(delta)
            issues.append(dict(**identity, previous=a['id'], next=b['id'], previousEnd=a['end'],
                               start=b['start'], end=b['end'], previousClosingMinor=a['closing'],
                               openingMinor=b['opening'], deltaMinor=delta, gap=gap, overlap=overlap,
                               reason='overlap' if overlap else 'balance-discontinuity' if delta else 'gap'))

    # Distinguish a broken account from siblings blocked only by source integrity.
    direct = set(held)
    links = defaultdict(set)
    first_account = {}
    for s in statements:
        digest = s.get('digest')
        if digest:
            a = s['account']
            b = first_account.setdefault(digest, a)
            links[a].add(b)
            links[b].add(a)
    for old, new in covered:
        links[old['account']].add(new['account'])
        links[new['account']].add(old['account'])
    pending = list(held)
    while pending:
        for other in links[pending.pop()] - held:
            pending.append(other)
            held.add(other)
    for item in accounts + issues:
        item['quarantined'] = item['account'] in held
        item['linkedHold'] = item['account'] in held - direct
    quarantine = {s['id'] for s in statements if s['account'] in held}
    postings = sum(len(s['rows']) for s in active)
    excluded = sum(len(s['rows']) for s, _ in covered)
    held_rows = sum(len(s['rows']) for s in active if s['account'] in held)
    direct_rows = sum(len(s['rows']) for s in active if s['account'] in direct)
    counts = dict(sections=len(statements), activeSections=len(active), postings=postings,
                  suppressed=excluded, accounts=len(accounts), gaps=gaps, discontinuities=discontinuities,
                  overlaps=overlaps, quarantinedAccounts=len(held), quarantinedSections=len(quarantine),
                  directHoldPostings=direct_rows, linkedHoldPostings=held_rows-direct_rows,
                  quarantinedPostings=held_rows, eligiblePostings=postings-held_rows)
    replacements = [dict(original=a['id'], successor=b['id']) for a, b in covered]
    return dict(counts=counts, accounts=accounts, issues=issues, quarantinedAccounts=sorted(held),
                quarantinedIds=sorted(quarantine), eligibleIds=sorted(seen-quarantine),
                replacements=sorted(replacements, key=lambda r: r['original']))
