"""Calendar-based recurring evidence and explicitly confirmed obligations."""
import calendar
import hashlib
from collections import defaultdict
from datetime import date

from money.categorization import CATEGORIES
from money.normalization import NORMALIZATION_VERSION
from money.merchant_rules import primary_description
from money.planning import Conflict, Planning, canonical, integer, month, protect_review, read_snapshot, text


DETECTION_VERSION = 'calendar-evidence-v1'


def shift_month(selected, offset):
    year, number = map(int, month(selected).split('-'))
    index = (year - 1) * 12 + number - 1 + offset
    if not 0 <= index < 9999 * 12:
        raise ValueError('Calendar period is outside supported years.')
    return f'{index // 12 + 1:04d}-{index % 12 + 1:02d}'


def allocate_cents(amount, count=12):
    integer(amount, 'Allocation amount', -(2**53 - 1))
    sign = -1 if amount < 0 else 1
    quotient, remainder = divmod(abs(amount), count)
    return [sign * (quotient + (index < remainder)) for index in range(count)]


def scheduled_date(anchor, selected):
    anchor = date.fromisoformat(anchor)
    year, number = map(int, month(selected).split('-'))
    return date(year, number, min(anchor.day, calendar.monthrange(year, number)[1])).isoformat()


def billing_period(anchor, posted, coverage_start_month=None):
    if coverage_start_month is not None:
        cycle = billing_period(anchor, posted)
        return shift_month(coverage_start_month, (int(cycle[:4]) - int(anchor[:4])) * 12)
    posted_date = date.fromisoformat(posted)
    anchor_month = anchor[5:7]
    candidates = [scheduled_date(anchor, f'{year:04d}-{anchor_month}')
                  for year in (posted_date.year - 1, posted_date.year, posted_date.year + 1)
                  if 1 <= year <= 9998]
    return min(candidates, key=lambda value: (abs((date.fromisoformat(value) - posted_date).days), value))[:7]


def occurrence_month(obligation, posted):
    if obligation['cadence'] == 'yearly':
        return billing_period(obligation['anchor_date'], posted)
    periods = []
    for offset in (-1, 0, 1):
        try:
            periods.append(shift_month(posted[:7], offset))
        except ValueError:
            continue
    observed = date.fromisoformat(posted)
    return min(periods, key=lambda period: (
        abs((date.fromisoformat(scheduled_date(obligation['anchor_date'], period)) - observed).days), period))


def migrate_recurring_history(db):
    columns = {row[1] for row in db.execute('PRAGMA table_info(recurring_obligations)')}
    for name in ('end_date', 'coverage_start_month'):
        if name not in columns:
            db.execute(f'ALTER TABLE recurring_obligations ADD COLUMN {name} TEXT')
    db.execute('''CREATE TABLE IF NOT EXISTS recurring_price_history (
        obligation_id INTEGER NOT NULL REFERENCES recurring_obligations(id),
        revision INTEGER NOT NULL, effective_from TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
        PRIMARY KEY(obligation_id,revision))''')
    db.execute('''INSERT OR IGNORE INTO recurring_price_history
        SELECT id,revision,anchor_date,amount_cents FROM recurring_obligations''')


def merchant_identity(row):
    if (row.get('classification_status') == 'accepted' and row.get('merchant_source')
            and row.get('merchant_id') and row.get('merchant_name')):
        identity = ['confirmed', row['merchant_source'], row['merchant_id']]
        name = row['merchant_name']
    else:
        identity = ['description', NORMALIZATION_VERSION, primary_description(row['description'])]
        name = row['description']
    key = hashlib.sha256(canonical(identity).encode()).hexdigest()
    return key, name


def eligible(row):
    return (row['kind'] == 'expense' and row.get('transaction_type', 'expense') == 'expense'
            and row['amount_cents'] < 0 and not row['irregular']
            and row['category'] in CATEGORIES)


class Recurring:
    def __init__(self, ledger):
        self.ledger = ledger
        self.db = ledger.db
        self.planning = Planning(ledger)

    def save(self, **payload):
        required = {'id', 'expected_revision', 'operation_id', 'name', 'section',
                    'cadence', 'amount_cents', 'anchor_date', 'category', 'status', 'transaction_ids'}
        if set(payload) - (required | {'end_date', 'price_effective_from', 'coverage_start_month'}) or not required <= set(payload):
            raise ValueError('Provide only the recurring save fields.')
        identifier = payload['id']
        if identifier is not None:
            integer(identifier, 'Recurring ID', 1)
        expected = integer(payload['expected_revision'], 'Expected revision')
        name = text(payload['name'], 'Name')
        amount = integer(payload['amount_cents'], 'Amount', 1)
        if payload['section'] not in ('bill', 'subscription'):
            raise ValueError('Section must be bill or subscription.')
        if payload['cadence'] not in ('monthly', 'yearly'):
            raise ValueError('Cadence must be monthly or yearly.')
        integer(amount * (12 if payload['cadence'] == 'monthly' else 1), 'Annual equivalent')
        if payload['status'] not in ('active', 'paused'):
            raise ValueError('Status must be active or paused.')
        if payload['category'] not in CATEGORIES:
            raise ValueError('Choose a canonical category.')
        anchor = payload['anchor_date']
        if not isinstance(anchor, str) or date.fromisoformat(anchor).isoformat() != anchor:
            raise ValueError('Anchor date must be YYYY-MM-DD.')
        if not 2 <= date.fromisoformat(anchor).year <= 9998:
            raise ValueError('Anchor year must be between 2 and 9998.')
        for key in ('end_date', 'price_effective_from'):
            value = payload.get(key)
            if value is not None and (not isinstance(value, str) or date.fromisoformat(value).isoformat() != value):
                raise ValueError(f'{key} must be YYYY-MM-DD or null.')
        if payload.get('end_date') is not None and payload['end_date'] < anchor:
            raise ValueError('End date cannot precede the recurring anchor.')
        if payload.get('price_effective_from') is not None and payload['price_effective_from'] < anchor:
            raise ValueError('Price effective date cannot precede the recurring anchor.')
        coverage = payload.get('coverage_start_month')
        if coverage is not None:
            month(coverage)
            if payload['cadence'] != 'yearly':
                raise ValueError('Coverage start month is available only for yearly payments.')
        ids = payload['transaction_ids']
        if not isinstance(ids, list) or len(ids) > 1000:
            raise ValueError('Link at most 1000 actual charges.')
        for value in ids:
            integer(value, 'Transaction ID', 1)
        if len(set(ids)) != len(ids):
            raise ValueError('Actual charge IDs must be unique.')

        def save():
            old = self.db.execute('SELECT * FROM recurring_obligations WHERE id=?',
                                  (identifier,)).fetchone() if identifier is not None else None
            if identifier is not None and (old is None or old['revision'] != expected):
                raise Conflict('Recurring payment changed. Load saved state.')
            end_date = payload.get('end_date', old['end_date'] if old else None)
            coverage = payload.get('coverage_start_month', old['coverage_start_month'] if old else None)
            if end_date is not None and end_date < anchor:
                raise ValueError('End date cannot precede the recurring anchor.')
            if coverage is not None and payload['cadence'] != 'yearly':
                raise ValueError('Remove annual coverage before changing to monthly cadence.')
            rows = {row['id']: row for row in self.ledger.transactions()}
            linked = []
            for value in ids:
                row = rows.get(value)
                if row is None or not eligible(row) or row['category'] != payload['category']:
                    raise ValueError('Actual charges must be regular negative expenses in the chosen category.')
                old_link = self.db.execute('SELECT obligation_id FROM recurring_charges WHERE transaction_id=?',
                                           (value,)).fetchone()
                if old_link and old_link['obligation_id'] != identifier:
                    raise Conflict('An actual charge is already linked to another obligation.')
                linked.append(row)
            schedule = {'cadence': payload['cadence'], 'anchor_date': anchor}
            months = sorted(billing_period(anchor, row['date'], coverage) if payload['cadence'] == 'yearly'
                            else occurrence_month(schedule, row['date']) for row in linked)
            for earlier, later in zip(months, months[1:]):
                if payload['cadence'] == 'yearly':
                    if later < shift_month(earlier, 12):
                        raise ValueError('Annual billing periods cannot overlap.')
                elif earlier == later:
                    raise ValueError('Only one actual charge per monthly period can be linked.')
            values = (name, payload['section'], payload['cadence'], amount, anchor,
                      payload['category'], payload['status'], end_date, coverage)
            if identifier is None:
                if expected:
                    raise Conflict('New recurring revision must be zero.')
                saved = self.db.execute('''INSERT INTO recurring_obligations
                    (name,section,cadence,amount_cents,anchor_date,category,status,end_date,coverage_start_month,revision)
                    VALUES(?,?,?,?,?,?,?,?,?,1)''', values).lastrowid
            else:
                cursor = self.db.execute('''UPDATE recurring_obligations SET name=?,section=?,cadence=?,
                    amount_cents=?,anchor_date=?,category=?,status=?,end_date=?,coverage_start_month=?,revision=revision+1
                    WHERE id=? AND revision=?''', values + (identifier, expected))
                if cursor.rowcount != 1:
                    raise Conflict('Recurring payment changed. Load saved state.')
                saved = identifier
                self.db.execute('DELETE FROM recurring_charges WHERE obligation_id=?', (saved,))
            for value in ids:
                self.db.execute('INSERT INTO recurring_charges VALUES(?,?)', (value, saved))
                protect_review(self.db, value)
            if old is None or old['amount_cents'] != amount or payload.get('price_effective_from') is not None:
                effective = payload.get('price_effective_from') or (anchor if old is None else max(anchor, date.today().isoformat()))
                self.db.execute('INSERT INTO recurring_price_history VALUES(?,?,?,?)',
                                (saved, expected + 1, effective, amount))
            links, reviews, annual = self.effective_links(rows)
            return self._obligation(self.db.execute(
                'SELECT * FROM recurring_obligations WHERE id=?', (saved,)).fetchone(),
                rows, links[saved], reviews[saved])
        return self.planning.mutate('recurring', payload, save)

    def _price_at(self, identifier, when, fallback):
        row = self.db.execute('''SELECT amount_cents FROM recurring_price_history
            WHERE obligation_id=? AND effective_from<=? ORDER BY effective_from DESC,revision DESC LIMIT 1''',
            (identifier, when)).fetchone()
        if row:
            return row[0]
        earliest = self.db.execute('''SELECT amount_cents FROM recurring_price_history
            WHERE obligation_id=? ORDER BY effective_from,revision LIMIT 1''', (identifier,)).fetchone()
        return earliest[0] if earliest else fallback

    def effective_links(self, transactions):
        rows = list(transactions.values()) if isinstance(transactions, dict) else transactions
        by_id = {row['id']: row for row in rows}
        obligations = [dict(row) for row in self.db.execute('SELECT * FROM recurring_obligations')]
        explicit = defaultdict(list)
        for row in self.db.execute('SELECT transaction_id,obligation_id FROM recurring_charges'):
            explicit[row['obligation_id']].append(row['transaction_id'])
        occupied = {identifier for identifiers in explicit.values() for identifier in identifiers}
        proposals = defaultdict(list)
        price_reviews = defaultdict(list)
        for obligation in obligations:
            seeds = [by_id[identifier] for identifier in explicit[obligation['id']]]
            scopes = {(row['account'], merchant_identity(row)[0], row['category']) for row in seeds}
            if len(scopes) != 1 or obligation['status'] != 'active':
                continue
            scope = next(iter(scopes))
            occupied_periods = {occurrence_month(obligation, row['date']) for row in seeds}
            candidates = defaultdict(list)
            for row in rows:
                if (row['id'] in occupied or not eligible(row)
                        or (row['account'], merchant_identity(row)[0], row['category']) != scope
                        ):
                    continue
                period = occurrence_month(obligation, row['date'])
                if period in occupied_periods:
                    continue
                due = scheduled_date(obligation['anchor_date'], period)
                if due < obligation['anchor_date'] or (obligation['end_date'] is not None and due > obligation['end_date']):
                    continue
                expected = date.fromisoformat(due)
                if abs((date.fromisoformat(row['date']) - expected).days) <= 3:
                    candidates[period].append(row)
            for values in candidates.values():
                if len(values) != 1:
                    continue
                row = values[0]
                amount = -row['amount_cents']
                expected_amount = self._price_at(obligation['id'],
                    scheduled_date(obligation['anchor_date'], occurrence_month(obligation, row['date'])),
                    obligation['amount_cents'])
                if abs(amount - expected_amount) <= max(100, expected_amount * 5 // 100):
                    proposals[row['id']].append(obligation['id'])
                else:
                    price_reviews[obligation['id']].append({
                        'transaction_id': row['id'], 'actual_cents': amount,
                        'expected_cents': expected_amount, 'requires_confirmation': True})
        links = {obligation['id']: list(explicit[obligation['id']]) for obligation in obligations}
        for identifier, owners in proposals.items():
            if len(owners) == 1:
                links[owners[0]].append(identifier)
        annual = [{'transaction_id': identifier, 'id': obligation['id'],
                   'anchor_date': obligation['anchor_date'],
                   'coverage_start_month': obligation['coverage_start_month']} for obligation in obligations
                  if obligation['cadence'] == 'yearly' for identifier in links[obligation['id']]]
        return links, price_reviews, annual

    def _obligation(self, row, transactions, effective=None, reviews=()):
        result = dict(row)
        ids = [item[0] for item in self.db.execute(
            'SELECT transaction_id FROM recurring_charges WHERE obligation_id=? ORDER BY transaction_id',
            (row['id'],))]
        explicit_ids = list(ids)
        if effective is not None:
            ids = sorted(effective)
        changes = []
        for identifier in ids:
            actual = -transactions[identifier]['amount_cents']
            expected_amount = self._price_at(row['id'], scheduled_date(row['anchor_date'],
                occurrence_month(row, transactions[identifier]['date'])), row['amount_cents'])
            tolerance = max(100, expected_amount * 5 // 100)
            if abs(actual - expected_amount) > tolerance:
                changes.append({'transaction_id': identifier, 'actual_cents': actual,
                                'expected_cents': expected_amount})
        result.update(transaction_ids=ids, price_changes=changes,
                      monthly_equivalent_cents=(row['amount_cents'] if row['cadence'] == 'monthly'
                                                else allocate_cents(row['amount_cents'])[0]),
                      annual_equivalent_cents=(row['amount_cents'] * 12 if row['cadence'] == 'monthly'
                                               else row['amount_cents']),
                      monthly_equivalent_is_rounded=row['cadence'] == 'yearly' and row['amount_cents'] % 12 != 0)
        result['price_changes'].extend(reviews)
        result['explicit_transaction_ids'] = explicit_ids
        result['price_history'] = [dict(item) for item in self.db.execute('''SELECT effective_from,amount_cents,revision
            FROM recurring_price_history WHERE obligation_id=? ORDER BY effective_from,revision''', (row['id'],))]
        integer(result['annual_equivalent_cents'], 'Annual equivalent')
        return result

    def read(self, selected_month, horizon=1, from_date=None, upcoming_offset=0, upcoming_limit=100,
             entity_offset=0, entity_limit=100, candidate_offset=0, candidate_limit=100):
        with read_snapshot(self.db):
            return self._read(selected_month, horizon, from_date, upcoming_offset, upcoming_limit,
                              entity_offset, entity_limit, candidate_offset, candidate_limit)

    def _read(self, selected_month, horizon, from_date, upcoming_offset, upcoming_limit,
              entity_offset, entity_limit, candidate_offset, candidate_limit):
        month(selected_month)
        integer(horizon, 'Horizon months', 1, 24)
        for value, name in ((upcoming_offset, 'Upcoming offset'), (entity_offset, 'Entity offset'),
                            (candidate_offset, 'Candidate offset')):
            integer(value, name, 0, 1_000_000)
        for value, name in ((upcoming_limit, 'Upcoming limit'), (entity_limit, 'Entity limit'),
                            (candidate_limit, 'Candidate limit')):
            integer(value, name, 1, 100)
        if from_date is None:
            from_date = selected_month + '-01'
        if (not isinstance(from_date, str) or date.fromisoformat(from_date).isoformat() != from_date
                or not from_date.startswith(selected_month + '-')):
            raise ValueError('from_date must be an ISO date in the selected month.')
        periods = [shift_month(selected_month, offset) for offset in range(horizon)]
        rows = {row['id']: row for row in self.ledger.transactions()}
        links, reviews, annual = self.effective_links(rows)
        obligations = [self._obligation(row, rows, links[row['id']], reviews[row['id']]) for row in self.db.execute(
            'SELECT * FROM recurring_obligations ORDER BY name,id')]
        upcoming = []
        for period in periods:
            for obligation in obligations:
                anchor = obligation['anchor_date']
                if (obligation['status'] != 'active' or period < anchor[:7]
                        or (obligation['cadence'] == 'yearly' and period[5:] != anchor[5:7])):
                    continue
                due = scheduled_date(anchor, period)
                if due < from_date or (obligation['end_date'] is not None and due > obligation['end_date']):
                    continue
                actual_ids = [identifier for identifier in obligation['transaction_ids']
                              if occurrence_month(obligation, rows[identifier]['date']) == period]
                expected_amount = self._price_at(obligation['id'], due, obligation['amount_cents'])
                upcoming.append({
                    'obligation_id': obligation['id'], 'name': obligation['name'], 'month': period, 'date': due,
                    'amount_cents': (sum(-rows[identifier]['amount_cents'] for identifier in actual_ids)
                                     if actual_ids else expected_amount),
                    'expected_amount_cents': expected_amount,
                    'status': 'actual' if actual_ids else 'estimate',
                    'transaction_ids': actual_ids,
                    'coverage': 'observed_charge' if actual_ids else 'unverified',
                })
        upcoming.sort(key=lambda item: (item['date'], item['obligation_id']))
        subscriptions = [item for item in obligations if item['section'] == 'subscription']
        bills = [item for item in obligations if item['section'] == 'bill']
        candidates = self.candidates(list(rows.values()), {identifier for ids in links.values() for identifier in ids})
        return {'month': selected_month,
                'subscriptions': subscriptions[entity_offset:entity_offset + entity_limit],
                'bills': bills[entity_offset:entity_offset + entity_limit],
                'entity_pagination': {'offset': entity_offset, 'limit': entity_limit,
                                      'subscriptions_total': len(subscriptions), 'bills_total': len(bills)},
                'candidates': candidates[candidate_offset:candidate_offset + candidate_limit],
                'candidate_pagination': {'offset': candidate_offset, 'limit': candidate_limit, 'total': len(candidates)},
                'upcoming_estimates': upcoming[upcoming_offset:upcoming_offset + upcoming_limit], 'horizon_months': horizon,
                'upcoming_scope': {'from_date': from_date,
                    'to_date': f"{periods[-1]}-{calendar.monthrange(int(periods[-1][:4]), int(periods[-1][5:]))[1]}",
                    'horizon_months': horizon, 'total': len(upcoming), 'offset': upcoming_offset, 'limit': upcoming_limit}}

    def candidates(self, rows, matched=frozenset()):
        linked = {row[0] for row in self.db.execute('SELECT transaction_id FROM recurring_charges')}
        linked.update(row[0] for row in self.db.execute('SELECT expense_transaction_id FROM reimbursement_allocations'))
        linked.update(matched)
        grouped = defaultdict(list)
        for row in rows:
            if eligible(row) and row['id'] not in linked:
                key, name = merchant_identity(row)
                grouped[(row['account'], key, row['category'])].append(row)
        candidates = []
        for (account, key, category), values in sorted(grouped.items()):
            values.sort(key=lambda item: (item['date'], item['id']))
            periods = defaultdict(list)
            for row in values:
                periods[row['date'][:7]].append(row)
            if any(len(items) != 1 for items in periods.values()):
                continue
            for cadence, count, step in (('monthly', 3, 1), ('yearly', 2, 12)):
                if len(values) < count:
                    continue
                evidence = values[-count:]
                if any(right['date'][:7] != shift_month(left['date'][:7], step)
                       for left, right in zip(evidence, evidence[1:])):
                    continue
                anchor_day = max(date.fromisoformat(item['date']).day for item in evidence)
                if any(abs(date.fromisoformat(item['date']).day - min(anchor_day,
                       calendar.monthrange(int(item['date'][:4]), int(item['date'][5:7]))[1])) > 3
                       for item in evidence):
                    continue
                amounts = sorted(-item['amount_cents'] for item in evidence)
                typical = amounts[len(amounts) // 2]
                if any(abs(amount - typical) > max(100, typical * 5 // 100) for amount in amounts):
                    continue
                latest = evidence[-1]
                candidates.append({
                    'key': hashlib.sha256(canonical([account, key, category, cadence]).encode()).hexdigest(),
                    'name': merchant_identity(latest)[1], 'account': account, 'category': category,
                    'cadence': cadence, 'amount_cents': -latest['amount_cents'],
                    'anchor_date': max(evidence, key=lambda item: date.fromisoformat(item['date']).day)['date'],
                    'transaction_ids': [item['id'] for item in evidence],
                    'detection_version': DETECTION_VERSION,
                    'evidence': [{'transaction_id': item['id'], 'date': item['date'],
                                  'amount_cents': -item['amount_cents']} for item in evidence],
                    'policy': {'minimum_occurrences': count, 'calendar_day_tolerance': 3,
                               'amount_baseline_cents': typical, 'amount_tolerance_cents': max(100, typical * 5 // 100)},
                    'reason': f'{count} consecutive calendar periods; exact merchant scope, category, day and amount tolerance.',
                })
                break
        return candidates
