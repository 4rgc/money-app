"""Read-only account-based PayPal purchase / outgoing bank charge candidates.

Candidates are always computed from current data. Nothing here is persisted and
the exact-CAD policy in paypal_reconciliation.py is not consulted or changed.
"""
import hashlib
import re
from datetime import date, datetime, timedelta

from money.conversion_rules import PRECISION, expected_charge
from money.exchange_rates import ExchangeRates
from money.planning import Conflict, canonical, integer, read_snapshot


POLICY = 'paypal-account-expected-match-v2'
WINDOW = timedelta(hours=24)
WINDOW_DAYS = 1
NEAR_DAYS = 3
_OFFSET = re.compile(r'(?:Z|UTC|GMT|[+-][0-9]{2}:?[0-9]{2})')
# PayPal exports name the zone by abbreviation. Each one fixes its own offset,
# including daylight time, so no zone database or DST guess is involved.
# CST is read as North American Central, as in PayPal's North American exports.
_ZONE_ABBREVIATIONS = {
    'NST': '-0330', 'NDT': '-0230', 'AST': '-0400', 'ADT': '-0300',
    'EST': '-0500', 'EDT': '-0400', 'CST': '-0600', 'CDT': '-0500',
    'MST': '-0700', 'MDT': '-0600', 'PST': '-0800', 'PDT': '-0700',
    'AKST': '-0900', 'AKDT': '-0800', 'HST': '-1000', 'JST': '+0900',
}
_EXPECTED_KEYS = ('status', 'reason', 'method', 'expected_currency', 'expected_amount_minor',
                  'rule_id', 'rule_revision', 'rate_observation_ids', 'rate_requested_date',
                  'rate_date', 'used_preceding_business_day', 'fee_applied')


def _instant(source_date, source_time, source_timezone, timestamp_utc=None):
    """Return an aware datetime only when the source really provides one."""
    try:
        if timestamp_utc:
            stamp = datetime.fromisoformat(timestamp_utc)
            return stamp if stamp.utcoffset() is not None else None
        if not source_time or not source_timezone:
            return None
        zone = source_timezone.strip()
        if zone.upper() in _ZONE_ABBREVIATIONS:
            zone = _ZONE_ABBREVIATIONS[zone.upper()]
        elif _OFFSET.fullmatch(zone):
            zone = '+0000' if zone in ('Z', 'UTC', 'GMT') else zone.replace(':', '')
        else:
            return None
        stamp = datetime.strptime(f'{source_date}T{source_time.strip()}{zone}', '%Y-%m-%dT%H:%M:%S%z')
        return stamp if stamp.date().isoformat() == source_date else None
    except ValueError:
        return None


def _limit_ok(difference, precision):
    return 2 * difference < 10 ** precision


class _Calculation:
    def __init__(self, db, rates=None):
        self.db = db
        self.rates = rates or ExchangeRates(db)
        self.charges = self._charges()
        self.regular = {row['id']: row['name'] for row in db.execute(
            "SELECT id,name FROM accounts WHERE account_type='regular'")}
        self._expected, self._qualifying, self._all = {}, {}, None

    def _charges(self):
        db = self.db
        protections = {}
        for code, sql in (
                ('manual_decision', 'SELECT transaction_id FROM classification_decisions WHERE manual_override=1'),
                ('linked_allocation', '''SELECT incoming_transaction_id FROM reimbursement_allocations
                    UNION SELECT expense_transaction_id FROM reimbursement_allocations'''),
                ('linked_recurrence', 'SELECT transaction_id FROM recurring_charges'),
                ('linked_transfer', '''SELECT debit_transaction_id FROM transfer_pairs
                    UNION SELECT credit_transaction_id FROM transfer_pairs'''),
                ('transfer_intent', 'SELECT id FROM transactions WHERE transfer_intent!=0')):
            for row in db.execute(sql):
                protections.setdefault(row[0], []).append(code)
        used_transactions = {row[0] for row in db.execute(
            'SELECT transaction_id FROM paypal_funding_matches')}
        charges = []
        for row in db.execute('''SELECT s.id source_id,s.account_id,s.import_id,s.source_row,s.currency,
                s.amount_minor,s.source_date,s.source_time,s.source_timezone,s.timestamp_utc,
                s.revision source_revision,s.transaction_id,t.description,t.kind,t.review_version
            FROM currency_sources s JOIN accounts a ON a.id=s.account_id AND a.account_type='regular'
            LEFT JOIN transactions t ON t.id=s.transaction_id
            WHERE s.amount_minor<0 AND COALESCE(t.cad_basis,'')!='unavailable'
              AND NOT EXISTS(SELECT 1 FROM paypal_currency_matches m WHERE m.outgoing_source_id=s.id)'''):
            if row['transaction_id'] is None or (row['transaction_id'] not in used_transactions
                                                  and row['kind'] in ('expense', 'unreviewed')):
                charges.append(dict(row))
        for row in db.execute('''SELECT t.id transaction_id,t.account_id,t.import_id,t.source_row,
                t.date source_date,t.amount_cents amount_minor,t.description,t.kind,t.review_version
            FROM transactions t JOIN accounts a ON a.id=t.account_id AND a.account_type='regular'
            WHERE t.amount_cents<0 AND t.kind IN ('expense','unreviewed')
              AND NOT EXISTS(SELECT 1 FROM currency_sources s WHERE s.transaction_id=t.id
                  OR (s.import_id=t.import_id AND s.source_row=t.source_row))
              AND NOT EXISTS(SELECT 1 FROM paypal_funding_matches f WHERE f.transaction_id=t.id)'''):
            charges.append(dict(row, source_id=None, currency='CAD', source_time=None,
                                source_timezone=None, timestamp_utc=None, source_revision=None))
        for charge in charges:
            charge['protections'] = sorted(protections.get(charge['transaction_id'], ()))
            charge['instant'] = _instant(charge['source_date'], charge['source_time'],
                                         charge['source_timezone'], charge['timestamp_utc'])
        return charges

    def purchases(self, group_id=None, event_key=None):
        where, args = '', ()
        if group_id is None and self._all is not None:
            return self._all
        if group_id is not None:
            where, args = 'AND p.group_id=? AND p.event_key=?', (group_id, event_key)
        rows = self.db.execute(f'''SELECT p.*,g.account_id,g.status group_status,g.date group_date,
                g.time group_time,g.timezone group_timezone,a.name account_name
            FROM paypal_native_events p JOIN paypal_groups g ON g.id=p.group_id
            JOIN accounts a ON a.id=g.account_id AND a.account_type='paypal'
            WHERE p.kind='purchase' {where} ORDER BY g.date,p.group_id,p.event_key''', args).fetchall()
        result = [self._purchase(row) for row in rows]
        if group_id is None:
            self._all = result
        return result

    def _purchase(self, row):
        funds = [dict(item) for item in self.db.execute('''SELECT event_key,currency,precision,amount_minor
            FROM paypal_native_events WHERE group_id=? AND kind='funding' AND amount_minor>0
            ORDER BY event_key''', (row['group_id'],))]
        if row['group_status'] != 'resolved':
            state = 'unresolved_group'
        elif self.db.execute('''SELECT 1 FROM paypal_currency_matches
                WHERE purchase_group_id=? AND purchase_event_key=?''',
                (row['group_id'], row['event_key'])).fetchone():
            state = 'matched'
        elif self.db.execute('SELECT 1 FROM paypal_funding_matches WHERE event_group_id=?',
                             (row['group_id'],)).fetchone():
            state = 'exact_cad_matched'
        elif len(funds) != 1:
            state = 'no_incoming_funds' if not funds else 'multiple_incoming_funds'
        else:
            state = 'open'
        instant = _instant(row['group_date'], row['group_time'], row['group_timezone'])
        evidence = []
        if row['cad_authority'] == 'paypal_conversion':
            evidence = [{'currency': 'CAD', 'amount_minor': row['cad_amount_cents']}]
        return {
            'group_id': row['group_id'], 'event_key': row['event_key'], 'state': state,
            'account_id': row['account_id'], 'account_name': row['account_name'],
            'currency': row['currency'], 'precision': row['precision'],
            'amount_minor': row['amount_minor'], 'date': row['group_date'],
            'time': row['group_time'], 'timezone': row['group_timezone'],
            'time_precision': 'timestamp' if instant else 'date', 'instant': instant,
            'cad_amount_cents': row['cad_amount_cents'], 'cad_authority': row['cad_authority'],
            'conversion_evidence': evidence, 'incoming_funds': funds[0] if len(funds) == 1 else None,
        }

    def _expect(self, purchase, account_id):
        key = (purchase['group_id'], purchase['event_key'], account_id)
        if key not in self._expected:
            result = expected_charge(
                self.db, account_id, purchase['date'], purchase['currency'], purchase['amount_minor'],
                precision=purchase['precision'], conversion_evidence=purchase['conversion_evidence'],
                rates=self.rates)
            self._expected[key] = {name: result[name] for name in _EXPECTED_KEYS}
        return self._expected[key]

    def pool(self, purchase, near_only=False):
        """Rank every current compatible charge for one purchase. Display order never decides uniqueness."""
        pday = date.fromisoformat(purchase['date'])
        items, incompatible = [], 0
        for charge in self.charges:
            cday = date.fromisoformat(charge['source_date'])
            if near_only and abs((cday - pday).days) > NEAR_DAYS:
                continue
            expected = self._expect(purchase, charge['account_id'])
            available = expected['status'] == 'available'
            if available and expected['expected_currency'] != charge['currency']:
                incompatible += 1
                continue
            days = abs((cday - pday).days)
            timestamps = purchase['instant'] is not None and charge['instant'] is not None
            if timestamps:
                delta = abs(charge['instant'] - purchase['instant'])
                seconds = delta.days * 86400 + delta.seconds
                within_time = delta <= WINDOW
            else:
                seconds, within_time = None, days <= WINDOW_DAYS
            difference = within_value = None
            if available:
                difference = abs(abs(charge['amount_minor']) - abs(expected['expected_amount_minor']))
                if PRECISION[charge['currency']] == 2:
                    within_value = _limit_ok(difference, 2)
            qualifies = bool(available and within_time and within_value)
            reasons = []
            if not within_time:
                reasons.append('time_outside_limit')
            if not available:
                reasons.append('expectation_unavailable:' + expected['reason'])
            elif within_value is None:
                reasons.append('unsupported_precision')
            elif not within_value:
                reasons.append('value_outside_limit')
            reasons.extend('protected:' + code for code in charge['protections'])
            items.append({
                'charge': {key: charge[key] for key in (
                    'source_id', 'transaction_id', 'import_id', 'source_row', 'account_id',
                    'currency', 'amount_minor', 'source_date', 'source_time', 'source_timezone',
                    'timestamp_utc', 'source_revision', 'description', 'review_version')},
                'account_name': self.regular[charge['account_id']],
                'charge_precision': 'timestamp' if charge['instant'] else 'date',
                'expected': expected,
                'compatible': True if available else None,
                'time_distance': {'precision': 'timestamp' if timestamps else 'date',
                                  'seconds': seconds, 'days': days},
                'value_difference_minor': difference,
                'within_time_limit': within_time, 'within_value_limit': within_value,
                'qualifies': qualifies, 'protections': list(charge['protections']),
                'auto_eligible': qualifies and not charge['protections'],
                'reasons': reasons,
            })

        def order(item):
            distance = item['time_distance']
            rank = distance['seconds'] if distance['seconds'] is not None else distance['days'] * 86400
            diff = item['value_difference_minor']
            charge = item['charge']
            return (rank, diff is None, diff or 0, charge['account_id'],
                    charge['source_id'] or 0, charge['transaction_id'] or 0)
        items.sort(key=order)
        return items, incompatible

    @staticmethod
    def identity(charge):
        return (charge['source_id'], charge['transaction_id'])

    def qualifying(self, purchase):
        key = (purchase['group_id'], purchase['event_key'])
        if key not in self._qualifying:
            items, _ = self.pool(purchase, near_only=True) if purchase['state'] == 'open' else ([], 0)
            self._qualifying[key] = {self.identity(item['charge']) for item in items if item['qualifies']}
        return self._qualifying[key]

    def evaluate(self, purchase, items):
        qualified = [item for item in items if item['qualifies']]
        others = [other for other in self.purchases()
                  if other['state'] == 'open'
                  and (other['group_id'], other['event_key']) != (purchase['group_id'], purchase['event_key'])]
        claims = {}
        for item in qualified:
            identity = self.identity(item['charge'])
            claims[identity] = [{'group_id': other['group_id'], 'event_key': other['event_key']}
                                for other in others if identity in self.qualifying(other)]
            item['claimed_by'] = claims[identity]
            if claims[identity]:
                item['reasons'].append('claimed_by_other_purchase')
                item['auto_eligible'] = False
        for item in items:
            item.setdefault('claimed_by', [])
        unavailable = sorted({(item['account_name'], item['expected']['reason']) for item in items
                              if item['expected']['status'] != 'available'})
        status, reasons, auto = 'review', [], None
        unsupported = any('unsupported_precision' in item['reasons'] and item['within_time_limit']
                          for item in items)
        if unsupported:
            reasons = ['unsupported_precision']
        elif len(qualified) == 0:
            reasons = ['no_qualifying_charge']
        elif len(qualified) > 1:
            reasons = ['multiple_qualifying_charges']
        if not unsupported and len(qualified) == 1:
            only = qualified[0]
            if only['protections']:
                reasons.append('protected_charge')
            if only['claimed_by']:
                reasons.append('competing_purchase_claim')
            if not reasons:
                status, auto = 'automatic', only['charge']
        return {'status': status, 'reasons': reasons, 'qualifying_count': len(qualified),
                'automatic_charge': auto,
                'unavailable_expectations': [{'account_name': name, 'reason': reason}
                                             for name, reason in unavailable]}


def _versions(db):
    rules = [list(row) for row in db.execute('''SELECT rule_id,max(revision) FROM account_fx_rule_versions
        GROUP BY rule_id ORDER BY rule_id''')]
    batch = db.execute('SELECT id FROM fx_rate_batches ORDER BY rowid DESC LIMIT 1').fetchone()
    return {'policy': POLICY, 'rules': rules, 'rate_batch_id': batch[0] if batch else None}


def _public(purchase):
    return {key: value for key, value in purchase.items() if key not in ('instant', 'conversion_evidence')}


def _fingerprint(versions, purchase, items, incompatible, outcome):
    return hashlib.sha256(canonical([versions, _public(purchase), purchase['conversion_evidence'],
                                     items, incompatible, outcome]).encode()).hexdigest()


def _inapplicable(purchase, versions):
    outcome = {'status': 'unavailable', 'reasons': [purchase['state']], 'qualifying_count': 0,
               'automatic_charge': None, 'unavailable_expectations': []}
    return outcome, _fingerprint(versions, purchase, [], 0, outcome)


def _compute(calculation, versions, purchase):
    if purchase['state'] != 'open':
        outcome, snapshot = _inapplicable(purchase, versions)
        return [], 0, outcome, snapshot
    items, incompatible = calculation.pool(purchase)
    outcome = calculation.evaluate(purchase, items)
    return items, incompatible, outcome, _fingerprint(versions, purchase, items, incompatible, outcome)


def candidates(db, group_id, event_key, *, offset=0, limit=20, snapshot_id=None, rates=None):
    """Ranked review list for one PayPal purchase; unavailable unless the purchase is still open."""
    if not isinstance(group_id, str) or not re.fullmatch('[a-f0-9]{64}', group_id) \
            or not isinstance(event_key, str) or not re.fullmatch('[a-f0-9]{64}', event_key):
        raise ValueError('Provide a PayPal purchase group ID and event key.')
    integer(offset, 'Offset')
    integer(limit, 'Limit', 1, 100)
    with read_snapshot(db):
        calculation = _Calculation(db, rates)
        found = calculation.purchases(group_id, event_key)
        if not found:
            raise ValueError('PayPal purchase was not found.')
        versions = _versions(db)
        purchase = found[0]
        items, incompatible, outcome, snapshot = _compute(calculation, versions, purchase)
        if snapshot_id is not None and snapshot_id != snapshot:
            raise Conflict('Matching candidates changed. Reload the first page.')
        page = [dict(item, rank=offset + index + 1) for index, item in enumerate(items[offset:offset + limit])]
        return {'policy': POLICY, 'snapshot_id': snapshot, 'versions': versions,
                'purchase': _public(purchase), 'outcome': outcome, 'offset': offset, 'limit': limit,
                'total': len(items), 'incompatible_count': incompatible, 'items': page}


def evaluate(db, *, rates=None):
    """Outcome and baseline for every open purchase; one calculation for imports, re-evaluation and confirmation."""
    with read_snapshot(db):
        calculation = _Calculation(db, rates)
        versions = _versions(db)
        results = []
        for purchase in calculation.purchases():
            if purchase['state'] != 'open':
                continue
            items, incompatible, outcome, snapshot = _compute(calculation, versions, purchase)
            results.append({'purchase': _public(purchase), 'outcome': outcome, 'snapshot_id': snapshot,
                            'total': len(items), 'incompatible_count': incompatible})
        return {'policy': POLICY, 'versions': versions, 'purchases': results}
