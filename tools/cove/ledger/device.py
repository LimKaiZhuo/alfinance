"""Read-only final projection for the authenticated owner-device KZ verifier.

The caller must hold the original read transaction through verification and
projection. Never run against a guessed database path. This module does no
file or network I/O. Neither secret key is ever part of the result.
"""
import hashlib
import hmac
import json
from collections import defaultdict


def require(condition):
    if not condition:
        raise ValueError('Historical source control held')


def project_verified(db, packet, snapshot, issuer, seed, maps):
    require(db.in_transaction and db.execute('PRAGMA query_only').fetchone() == (1,))
    require(len(seed) == 32)
    key = hmac.digest(seed, b'alfinance-row-v1', 'sha256')

    def opaque(domain, *parts):
        raw = json.dumps([domain, *parts], ensure_ascii=True, separators=(',', ':')).encode()
        return hmac.digest(key, raw, 'sha256').hex()[:32]

    def deposit_id(alias, sid, fp):
        pair = json.dumps([sid, fp], ensure_ascii=True, separators=(',', ':')).encode()
        ref = hashlib.sha256(pair).hexdigest()
        return hmac.digest(key, json.dumps([alias, ref], separators=(',', ':')).encode(), 'sha256').hex()

    lookup = {r['id']: r for r in packet['rows']}
    statuses = {tuple(row[:3]): row[3] for row in maps['statuses']}
    columns = """
     SELECT s.account_type,s.id,s.account_fingerprint,s.period_end,
      s.opening_balance_minor,s.amount_due_minor,t.id,e.row_fingerprint,
      t.transaction_date,t.posting_date,t.amount_minor,t.direction,t.review_status,
      t.classification_status,d.accepted_source,d.flow_type,d.purpose_node_id,
      n.name,p.name,d.accepted_prediction_id
     FROM statements s JOIN transactions t ON t.statement_id=s.id
     JOIN extracted_rows e ON e.id=t.primary_extracted_row_id AND e.statement_id=s.id
     JOIN transaction_source_rows l ON l.transaction_id=t.id AND l.extracted_row_id=e.id
     LEFT JOIN transaction_dimensions d ON d.transaction_id=t.id
     LEFT JOIN purpose_nodes n ON n.id=d.purpose_node_id
     LEFT JOIN purpose_nodes p ON p.id=n.parent_id
     WHERE t.is_active=1 AND s.extraction_status='passed' AND s.reconciliation_status='passed'
       AND s.reconciliation_delta_minor=0 AND l.relationship='source'
       AND e.row_state='transaction' AND e.extraction_status='passed' AND t.extraction_status='passed'
       AND t.currency='SGD' AND e.raw_currency=t.currency AND t.amount_minor=e.raw_amount_minor
       AND t.direction=e.raw_direction AND t.transaction_date=e.raw_transaction_date
       AND (s.account_type='bank' OR (t.posting_date=e.raw_posting_date
         AND t.foreign_amount_minor IS e.raw_foreign_amount_minor
         AND t.foreign_currency IS e.raw_foreign_currency))
     ORDER BY s.period_end,s.id,e.row_index"""
    reviewed = set()
    for tid, ref, linked, source in db.execute("""
        SELECT x.transaction_id,x.review_event_id,r.id,d.accepted_source
        FROM reviewed_examples x JOIN transactions t ON t.id=x.transaction_id
        LEFT JOIN review_events r ON r.id=x.review_event_id AND r.transaction_id=t.id
        LEFT JOIN transaction_dimensions d ON d.transaction_id=t.id
        WHERE t.is_active=1 AND x.is_active=1"""):
        require(ref and ref == linked and source == 'human_review' and tid not in reviewed)
        reviewed.add(tid)
    controls = dict(human=0, automatic=0, unresolved=0, superseded=0, bank=0, card=0, cycles=0)
    bank, cards, seen, labels, names = [], {}, set(), {}, defaultdict(set)
    for (kind, sid, account, end, opening, due, tid, fp, date, posted, amount, direction, review,
         status, source, flow, purpose, leaf, parent, pred) in db.execute(columns):
        require(kind in ('bank', 'credit_card') and (sid, fp) not in seen and fp and account)
        seen.add((sid, fp))
        require(direction in ('outflow', 'inflow') and amount > 0)
        signed = amount if direction == 'inflow' else -amount
        refs, node = [], None
        if status != 'accepted':
            require(not source and not flow and not purpose and status in ('predicted', 'invalidated', 'pending'))
            controls['unresolved'] += 1
        else:
            require(flow and purpose and leaf)
            node = opaque('purpose', purpose)
            labels[node] = (parent, leaf)
            names[leaf].add(node)
            if source == 'human_review':
                events = {e[0]: e[1:] for e in db.execute("""
                  SELECT x.id,x.supersedes_id,x.is_active,x.review_event_id,r.after_json
                  FROM reviewed_examples x JOIN review_events r
                   ON x.review_event_id=r.id AND x.transaction_id=r.transaction_id
                  WHERE x.transaction_id=?""", (tid,))}
                active, = [eid for eid, entry in events.items() if entry[1]]
                while active:
                    prev, current, ref, raw = events.pop(active)
                    if current:
                        decision = json.loads(raw)
                        require(decision['flow_type'] == flow and decision['purpose_node_id'] == purpose)
                    refs.append(opaque('review', ref))
                    active = prev
                require(not events and refs)
                refs.reverse()
                controls['human'] += 1
                controls['superseded'] += len(refs) - 1
            else:
                require(source in ('codex_verified_auto', 'codex_verified_auto_v3', 'codex_final_auto_v1'))
                if source == 'codex_final_auto_v1':
                    (ref, raw), = db.execute("""SELECT id,final_result_json FROM final_classification_queue
                      WHERE transaction_id=? AND status='accepted'""", (tid,))
                    final = json.loads(raw)
                    require(final['transaction_id'] == tid)
                    d = final['prediction']['dimensions']
                    require(d['purpose']['value'] == purpose and d['flow_type']['value'] == flow)
                else:
                    (raw,), = db.execute("""SELECT prediction_json FROM classification_predictions
                      WHERE transaction_id=? AND id=?""", (tid, pred))
                    d = json.loads(raw)
                    require(d['purpose'] == purpose and d['flow_type'] == flow)
                    ref = pred
                    if source == 'codex_verified_auto_v3':
                        (ref, candidate, verifier, raw), = db.execute("""SELECT id,candidate_prediction_id,
                          verifier_prediction_id,final_dimensions_json FROM classification_gate_decisions
                          WHERE transaction_id=? AND outcome='auto_accept'""", (tid,))
                        d = json.loads(raw)
                        require(pred in (candidate, verifier) and d['purpose'] == purpose and d['flow_type'] == flow)
                require(ref)
                refs = [opaque(source, ref)]
                controls['automatic'] += 1
        require((tid in reviewed) == (source == 'human_review'))
        reviewed.discard(tid)
        tail = [node, flow, status, source, refs]
        if kind == 'bank':
            alias = maps['sources'][hashlib.sha256(account.encode()).hexdigest()]
            ident = deposit_id(alias, sid, fp)
            code = maps['purposes'][purpose] if node else 'Unclassified'
            state = statuses[review, status, source]
            require(lookup.pop(ident) == dict(id=ident, alias=alias, date=date, amount=signed, category=code, status=state))
            bank.append([ident, alias, date, signed, code, state, *tail])
            controls['bank'] += 1
        else:
            cycle = cards.setdefault(sid, dict(id=opaque('cycle', sid), account=opaque('account', account),
                end=end, opening=-opening, closing=-due, count=0, credits=0, debits=0, rows=[]))
            cycle['rows'].append([opaque('row', sid, fp), posted, signed, date, *tail])
            cycle['count'] += 1
            cycle['credits' if signed > 0 else 'debits'] += amount
            controls['card'] += 1
    require(not reviewed and not lookup and len(seen) == db.execute('SELECT count(*) FROM transactions WHERE is_active=1').fetchone()[0])
    require(all(s['opening'] + s['credits'] - s['debits'] == s['closing'] for s in cards.values()))
    controls['cycles'] = len(cards)
    purposes = [[key, leaf if len(names[leaf]) == 1 else parent + ' / ' + leaf]
                for key, (parent, leaf) in sorted(labels.items())]
    require(len({label for key, label in purposes}) == len(purposes))
    return dict(schema=1, snapshot=snapshot, issuer=issuer, purposes=purposes,
                bank=bank, cards=list(cards.values()), controls=controls)
