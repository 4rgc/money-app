"""Explicit correction of categorized bank charges backed by PayPal evidence."""
import hashlib
import re
from datetime import date

from money import categorization, merchant_matching, merchant_rules, transfers
from money.paypal_reprocessing import PayPalReprocessing
from money.planning import Conflict, Planning, canonical, integer, protect_review, read_snapshot


POLICY = 'categorized-paypal-reconciliation-v1'
_FIELDS = ('category', 'irregular', 'group_name')


class PayPalReconciliation:
    def __init__(self, ledger, workspace_id):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    def _baseline(self):
        base = PayPalReprocessing(self.ledger, self.workspace_id)._baseline([])
        proposals = [list(row) for row in self.db.execute(
            'SELECT * FROM categorization_proposals ORDER BY rowid')]
        return hashlib.sha256(canonical([POLICY, base, proposals]).encode()).hexdigest()

    def _banks(self):
        from money.currency_storage import legacy_cad_exclusions
        excluded = legacy_cad_exclusions(self.db)
        return [dict(row) for row in self.db.execute('''SELECT t.*,
            coalesce(d.manual_override,0) manual_override FROM transactions t
            JOIN accounts a ON a.id=t.account_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id
            WHERE a.account_type='regular' AND t.kind='expense' AND t.amount_cents<0
              AND (lower(t.description) LIKE '%paypal%' OR t.paypal_transfer_intent=1)
            ORDER BY t.date DESC,t.id DESC''') if row['id'] not in excluded]

    def _candidates(self):
        banks = self._banks()
        events = [dict(row) for row in self.db.execute('''SELECT e.* FROM paypal_events e
            JOIN paypal_groups g ON g.id=e.group_id JOIN accounts a ON a.id=g.account_id
            WHERE e.kind='funding' AND e.settlement_eligible=1 AND a.account_type='paypal' ''')]
        by_bank, by_event = {}, {}
        for bank in banks:
            for event in events:
                distance = abs((date.fromisoformat(bank['date']) - date.fromisoformat(event['date'])).days)
                if distance <= 7 and event['amount_cents'] == -bank['amount_cents']:
                    key = (event['group_id'], event['event_key'])
                    by_bank.setdefault(bank['id'], []).append((distance, key))
                    by_event.setdefault(key, []).append((distance, bank['id']))

        def nearest(candidates):
            if not candidates:
                return None
            minimum = min(row[0] for row in candidates)
            winners = [row[1] for row in candidates if row[0] == minimum]
            return winners[0] if len(winners) == 1 else None

        result = []
        for bank in banks:
            if self.db.execute('SELECT 1 FROM paypal_funding_matches WHERE transaction_id=?',
                               (bank['id'],)).fetchone():
                continue
            candidates = by_bank.get(bank['id'], [])
            key = nearest(candidates)
            reason = ('No established CAD purchase funding within seven days. Re-evaluate retained '
                      'PayPal evidence first if its lifecycle is unresolved.')
            if candidates:
                reason = 'Ambiguous or competing funding candidates; no pair can be selected safely.'
            if key is not None and nearest(by_event[key]) == bank['id']:
                reason = ''
            result.append({'bank': bank, 'key': key if not reason else None, 'reason': reason})
        return result

    @staticmethod
    def _display(row):
        return {key: row[key] for key in (
            'id', 'account', 'date', 'description', 'amount_cents', 'category',
            'irregular', 'group_name', 'review_version', 'manual_override')}

    def inventory(self, offset=0, limit=20, snapshot_id=None):
        integer(offset, 'Offset')
        integer(limit, 'Limit', 1, 100)
        with read_snapshot(self.db):
            baseline = self._baseline()
            if snapshot_id is not None and snapshot_id != baseline:
                raise Conflict('Reconciliation inventory changed. Reload the first page.')
            rows = self._candidates()
            items = []
            for row in rows[offset:offset + limit]:
                reason = row['reason']
                if not reason:
                    try:
                        self._pair(row['bank']['id'], True)
                    except Conflict as error:
                        reason = str(error)
                items.append({'bank': self._display(row['bank']), 'reason': reason,
                              'eligible': not reason})
            return {'workspace_id': self.workspace_id, 'snapshot_id': baseline,
                    'offset': offset, 'limit': limit, 'total': len(rows),
                    'items': items}

    def _context(self, row):
        source = self.ledger.transaction_source(row['id'])
        context = merchant_matching.ledger_context(dict(zip(source['headers'], source['values'])))
        mapping = source['mapping']
        return {'institution': mapping.get('institution', ''),
                'source_type': context.get('source_type', ''),
                'country': context.get('country', '')}

    def _pair(self, bank_id, include_manual):
        candidate = next((item for item in self._candidates() if item['bank']['id'] == bank_id), None)
        if not candidate:
            raise Conflict('Bank charge is no longer an unreconciled candidate.')
        if candidate['reason']:
            raise Conflict(candidate['reason'])
        bank = candidate['bank']
        if bank['manual_override'] and not include_manual:
            raise Conflict('This bank entry has a protected manual decision. Explicitly include it.')
        if bank['category'] not in categorization.CATEGORIES:
            raise Conflict('Confirm a spending category on the bank entry before reconciliation.')
        group_id, event_key = candidate['key']
        group = self.db.execute('SELECT status FROM paypal_groups WHERE id=?', (group_id,)).fetchone()
        if not group or group['status'] != 'resolved':
            raise Conflict('Re-evaluate the unresolved PayPal lifecycle before pairing this charge.')
        if self.db.execute('''SELECT 1 FROM paypal_funding_matches
            WHERE event_group_id=? AND event_key=? AND transaction_id<>?''',
            (group_id, event_key, bank_id)).fetchone():
            raise Conflict('Funding is already matched to another bank transaction. Review that relationship separately.')
        merchants = self.db.execute('''SELECT t.*,coalesce(d.manual_override,0) manual_override
            FROM paypal_events e JOIN transactions t ON t.id=e.transaction_id
            LEFT JOIN classification_decisions d ON d.transaction_id=t.id
            WHERE e.group_id=? AND e.kind='purchase' ''', (group_id,)).fetchall()
        if len(merchants) != 1:
            raise Conflict('Funding does not establish one supported merchant purchase.')
        merchant = dict(merchants[0])
        if (merchant['kind'] != 'expense' or merchant['amount_cents'] != bank['amount_cents']
                or merchant['transfer_intent'] or merchant['paypal_transfer_intent']):
            raise Conflict('The merchant event does not establish this exact CAD purchase.')
        for row in (bank, merchant):
            if self.db.execute('''SELECT 1 FROM reimbursement_allocations
                WHERE incoming_transaction_id=? OR expense_transaction_id=?
                UNION SELECT 1 FROM recurring_charges WHERE transaction_id=?
                UNION SELECT 1 FROM transfer_pairs WHERE debit_transaction_id=? OR credit_transaction_id=?''',
                (row['id'],) * 5).fetchone() or row['transfer_intent']:
                raise Conflict('Resolve linked allocation, recurrence or Transfer decisions separately.')
        if merchant['manual_override'] and any(merchant[key] != bank[key] for key in _FIELDS):
            raise Conflict('The protected merchant decision conflicts. Resolve it separately.')
        return bank, merchant, group_id, event_key

    def _learn(self, bank, merchant):
        context = self._context(bank)
        prior = merchant_rules.resolve(self.db, bank['description'], account=bank['account'],
                                       institution=context['institution'])
        if prior and prior['status'] == 'review':
            raise Conflict('Bank always-review or conflicting knowledge prevents future reuse.')
        direction = 'outflow'
        transfers.remember_type(self.db, bank['description'], bank['account'],
            context['institution'], 'paypal_transfer', source_type=context['source_type'],
            direction_scope=direction, country=context['country'])
        winner = transfers.confirmed_type(self.db, bank['description'], bank['account'],
            context['institution'], context['source_type'], amount_cents=bank['amount_cents'],
            country=context['country'])
        if not winner or winner['kind'] != 'paypal_transfer':
            raise Conflict('Conflicting bank type authority prevents safe future reuse.')
        current = merchant_rules.resolve(self.db, merchant['description'], account=merchant['account'],
                                         institution='PayPal')
        if current and current['status'] == 'review':
            raise Conflict('Merchant always-review or conflicting knowledge prevents future reuse.')
        merchant_context = self._context(merchant)
        rules = self.db.execute('''SELECT core,match_scope FROM confirmed_category_rules
            WHERE source='ledger' AND source_hash='' AND active=1 AND account_scope=?
              AND institution_scope='PayPal' AND country_scope=? AND direction_scope='outflow'
              AND source_type_scope=? AND matching_version=? LIMIT 101''',
            (merchant['account'], merchant_context['country'], merchant_context['source_type'],
             merchant_matching.MATCHING_VERSION)).fetchall()
        core = merchant_matching.core(merchant['description'])
        matching = [row for row in rules if row['core'] == core or
                    (row['match_scope'] == 'branches' and merchant_matching.branch_match(row['core'], core))]
        if len(rules) > 100 or len(matching) > 1:
            raise Conflict('Ambiguous merchant category authority prevents safe future reuse.')
        learned = merchant_matching.confirmed_category_for(self.db,
            description=merchant['description'], account=merchant['account'], institution='PayPal',
            country=merchant_context['country'], source_type=merchant_context['source_type'],
            direction=direction)
        if learned and learned['category'] != bank['category']:
            raise Conflict('An existing merchant category rule conflicts with future reuse.')
        merchant_rules.save_rule(self.db, scope='exact_description', value=merchant['description'],
            category=bank['category'], account=merchant['account'], institution='PayPal',
            merchant=current.get('merchant') if current else None)
        return {'bank_description': merchant_rules.primary_description(bank['description']),
                'bank_account': bank['account'], **context, 'direction': direction,
                'merchant_description': merchant_rules.primary_description(merchant['description']),
                'merchant_account': merchant['account'], 'merchant_institution': 'PayPal',
                'category': bank['category']}

    def _run(self, bank_id, include_manual, remember):
        bank, merchant, group_id, event_key = self._pair(bank_id, include_manual)
        old_pairs = {tuple(row) for row in self.db.execute(
            'SELECT event_group_id,event_key,transaction_id FROM paypal_funding_matches')}
        existing_type = self.db.execute('SELECT * FROM confirmed_transaction_type_rules WHERE id=?',
                                        (bank['type_rule_id'],)).fetchone()
        knowledge = self._learn(bank, merchant) if remember else None
        self.db.execute('''UPDATE transactions SET paypal_transfer_intent=1,
            type_rule_id=NULL,type_rule_revision=0,type_rule_baseline_kind='',
            review_version=review_version+1 WHERE id=?''', (bank_id,))
        if not merchant['manual_override']:
            self.db.execute('''UPDATE transactions SET category=?,irregular=?,group_name=?,
                review_version=review_version+1 WHERE id=?''',
                (*[bank[key] for key in _FIELDS], merchant['id']))
        for row in (bank, merchant):
            if row['id'] == merchant['id'] and row['manual_override']:
                continue
            protect_review(self.db, row['id'])
            self.db.execute('''UPDATE classification_decisions SET category=?,status='accepted',
                category_provenance=? WHERE transaction_id=?''',
                (bank['category'], canonical({'source': POLICY, 'bank_id': bank_id,
                                             'merchant_id': merchant['id']}), row['id']))
        self.ledger._reconcile_paypal_funding()
        new_pairs = {tuple(row) for row in self.db.execute(
            'SELECT event_group_id,event_key,transaction_id FROM paypal_funding_matches')}
        expected = (group_id, event_key, bank_id)
        if new_pairs != old_pairs | {expected}:
            raise Conflict('Reconciliation would alter another funding relationship. Resolve it separately.')
        return {'workspace_id': self.workspace_id, 'policy': POLICY,
                'bank': self._display(bank), 'merchant': self._display(merchant),
                'group_id': group_id, 'funding_event_key': event_key,
                'merchant_after': {key: bank[key] for key in _FIELDS},
                'before_cents': -bank['amount_cents'] - merchant['amount_cents'],
                'after_cents': -merchant['amount_cents'], 'knowledge': knowledge,
                'bank_type_rule': dict(existing_type) if existing_type else None,
                'include_manual': include_manual, 'remember': remember}

    @staticmethod
    def _validate(bank_id, include_manual, remember):
        integer(bank_id, 'Bank transaction ID', 1)
        if type(include_manual) is not bool or type(remember) is not bool:
            raise ValueError('Manual inclusion and future reuse must be boolean.')

    def preview(self, bank_id, *, include_manual=False, remember=False):
        from money.ledger import Ledger
        self._validate(bank_id, include_manual, remember)
        with read_snapshot(self.db):
            baseline = self._baseline()
            scratch = Ledger(':memory:')
            try:
                self.db.backup(scratch.db)
                with scratch.db:
                    scratch.db.execute('BEGIN IMMEDIATE')
                    result = PayPalReconciliation(scratch, self.workspace_id)._run(
                        bank_id, include_manual, remember)
            finally:
                scratch.db.close()
        token = hashlib.sha256(canonical([baseline, bank_id, include_manual, remember]).encode()).hexdigest()
        return dict(result, preview_token=token)

    def apply(self, *, bank_id, include_manual, remember, preview_token, operation_id, confirm):
        self._validate(bank_id, include_manual, remember)
        if confirm is not True or not isinstance(preview_token, str) or not re.fullmatch('[a-f0-9]{64}', preview_token):
            raise ValueError('Provide explicit confirmation and a valid preview token.')
        payload = dict(bank_id=bank_id, include_manual=include_manual, remember=remember,
                       preview_token=preview_token, operation_id=operation_id, confirm=confirm)

        def save():
            expected = hashlib.sha256(canonical(
                [self._baseline(), bank_id, include_manual, remember]).encode()).hexdigest()
            if expected != preview_token:
                raise Conflict('Reconciliation baseline changed. Reload and preview again.')
            return self._run(bank_id, include_manual, remember)
        return Planning(self.ledger).mutate('paypal_reconcile', payload, save)
