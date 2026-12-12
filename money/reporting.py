"""Snapshot reports over exact signed expense contributions."""
import hashlib
import json
from collections import defaultdict
from contextlib import contextmanager

from money.planning import Conflict, Planning, canonical, checked_money, integer, month
from money.recurring import Recurring, allocate_cents, billing_period, merchant_identity, shift_month


def spending(row):
    return (row['kind'] == 'expense' and row.get('transfer_status') != 'paired'
            and row.get('paypal_transfer_status') != 'matched')


def requires_review(row, allocated=0):
    if row['amount_cents'] > 0 and allocated == row['amount_cents']:
        return False
    return row['kind'] == 'unreviewed' or (spending(row) and row['category'] == 'Uncategorized')


def prorate_members(members, periods, origin):
    cumulative = 0
    before = [0] * 12
    result = []
    for item in sorted(members, key=lambda value: (-value['contribution_cents'], value['contribution_id'])):
        cumulative += item['contribution_cents']
        after = allocate_cents(cumulative)
        for index, period in enumerate(periods):
            result.append(dict(item, contribution_id=f"{item['contribution_id']}:{origin}:{index}",
                contribution_cents=after[index] - before[index], report_month=period, origin=origin))
        before = after
    return result


class Reporting:
    def __init__(self, ledger, workspace_id=''):
        self.ledger = ledger
        self.db = ledger.db
        self.workspace_id = workspace_id

    @contextmanager
    def snapshot(self):
        with self.db:
            self.db.execute('BEGIN')
            rows = self.ledger.transactions()
            groups = [dict(row) for row in self.db.execute('SELECT * FROM irregular_plans')]
            allocations = [dict(row) for row in self.db.execute('SELECT * FROM reimbursement_allocations')]
            remainders = [dict(row) for row in self.db.execute('SELECT * FROM reimbursement_sets')]
            annual = Recurring(self.ledger).effective_links(rows)[2]
            coverage = self._coverage_data()
            budgets = [dict(row) for row in self.db.execute('SELECT * FROM monthly_budgets ORDER BY month')]
            identity = hashlib.sha256(canonical([self.workspace_id, rows, groups, allocations,
                                                remainders, annual, coverage, budgets]).encode()).hexdigest()
            yield rows, groups, allocations, remainders, annual, coverage, identity, budgets

    def _coverage_data(self):
        imports = [row[0] for row in self.db.execute('''SELECT omitted_by_month
            FROM imports LEFT JOIN import_coverage ON import_coverage.import_id=imports.id''')]
        unresolved = [row[0] for row in self.db.execute('''SELECT g.date FROM paypal_groups g
            LEFT JOIN paypal_group_problems p ON p.group_id=g.id
            WHERE g.status='unresolved' OR (p.group_id IS NOT NULL AND NOT (
                g.status='resolved' AND g.problem_kind='missing_cad_evidence' AND EXISTS(
                    SELECT 1 FROM paypal_native_events n WHERE n.group_id=g.id AND n.kind='purchase'
                    AND n.cad_amount_cents IS NULL)))''')]
        native = '''SELECT e.date,n.currency FROM paypal_native_events n JOIN paypal_events e
              ON e.group_id=n.group_id AND e.event_key=n.event_key
            JOIN paypal_groups g ON g.id=n.group_id
            WHERE n.kind='purchase' AND g.status='resolved' AND '''
        order = ' ORDER BY e.date,n.group_id,n.event_key'
        cad_unavailable = [(row[0], row[1]) for row in self.db.execute(
            native + 'n.cad_amount_cents IS NULL' + order)]
        native_review = [row[0] for row in self.db.execute(
            native + "n.cad_transaction_id IS NULL AND n.category='Uncategorized' AND n.manual_override=0"
            + order)]
        conflicts = [row[0] for row in self.db.execute('''SELECT g.date FROM paypal_group_problems p
            JOIN paypal_groups g ON g.id=p.group_id WHERE p.reason LIKE 'PayPal funding relationships%' ''')]
        overlap = [(row[0], row[1]) for row in self.db.execute('''SELECT DISTINCT t.id,t.date
            FROM transactions t JOIN paypal_events e ON e.kind='funding' AND e.amount_cents=-t.amount_cents
            JOIN paypal_groups g ON g.id=e.group_id AND g.account_id!=t.account_id
            WHERE t.paypal_transfer_intent=1 AND abs(julianday(g.date)-julianday(t.date))<=7
            AND NOT EXISTS(SELECT 1 FROM paypal_funding_matches m WHERE m.transaction_id=t.id)
            AND NOT EXISTS(SELECT 1 FROM currency_sources s JOIN paypal_currency_matches c
                ON c.outgoing_source_id=s.id WHERE s.transaction_id=t.id)''')]
        overlap_periods = [(row[0], row[1]) for row in self.db.execute('''SELECT DISTINCT t.id,e.date
            FROM transactions t JOIN paypal_events e ON e.kind='funding' AND e.amount_cents=-t.amount_cents
            JOIN paypal_groups g ON g.id=e.group_id AND g.account_id!=t.account_id
            WHERE t.paypal_transfer_intent=1 AND abs(julianday(g.date)-julianday(t.date))<=7
            AND NOT EXISTS(SELECT 1 FROM paypal_funding_matches m WHERE m.transaction_id=t.id)
            AND NOT EXISTS(SELECT 1 FROM currency_sources s JOIN paypal_currency_matches c
                ON c.outgoing_source_id=s.id WHERE s.transaction_id=t.id)''')]
        rate_unavailable = [row[0] for row in self.db.execute(
            "SELECT date FROM transactions WHERE cad_basis='unavailable'")]
        return {'imports': imports, 'unresolved': unresolved, 'rate_unavailable': rate_unavailable, 'conflicts': conflicts,
                'overlap': overlap + overlap_periods, 'cad_unavailable': cad_unavailable,
                'native_review': native_review}

    def _coverage(self, rows, selected, data, issues=()):
        allocated = {row[0]: row[1] for row in self.db.execute('''SELECT incoming_transaction_id,
            sum(amount_cents) FROM reimbursement_allocations GROUP BY incoming_transaction_id''')}
        pending = [row for row in rows if (not selected or row['date'].startswith(selected + '-'))
                   and requires_review(row, allocated.get(row['id'], 0))]
        omitted = sum((json.loads(item).get(selected, 0) if selected else sum(json.loads(item).values()))
                      for item in data['imports'] if item is not None)
        unknown = sum(item is None for item in data['imports'])
        unresolved = sum(not selected or value.startswith(selected + '-') for value in data['unresolved'])
        overlap = sum(not selected or value.startswith(selected + '-') for value in data['conflicts'])
        overlap += len({identifier for identifier, value in data['overlap']
                        if not selected or value.startswith(selected + '-')})
        unavailable = [currency for value, currency in data['cad_unavailable']
                       if not selected or value.startswith(selected + '-')]
        return {'incomplete': True, 'calendar_coverage_verified': False,
                'paypal_cad_unavailable_count': len(unavailable),
                'paypal_cad_unavailable_by_currency': {code: unavailable.count(code)
                                                       for code in sorted(set(unavailable))},
                'foreign_rate_unavailable_count': sum(
                    not selected or value.startswith(selected + '-') for value in data['rate_unavailable']),
                'paypal_native_review_count': sum(not selected or value.startswith(selected + '-')
                                                  for value in data['native_review']),
                'unreviewed_count': len(pending), 'omitted_count': omitted,
                'unknown_import_count': unknown, 'paypal_unresolved_count': unresolved,
                'paypal_overlap_count': overlap,
                'planning_review_reasons': [item['reason'] for item in issues],
                'proration_review_count': len(issues)}

    def _contributions(self, rows, groups, allocations, remainders, annual, basis):
        by_id = {row['id']: row for row in rows}
        allocated_in = defaultdict(int)
        offset_by_target = defaultdict(list)
        for item in allocations:
            allocated_in[item['incoming_transaction_id']] += item['amount_cents']
            offset_by_target[item['expense_transaction_id']].append(item)
        result = []
        issues = []

        def contribution(row, amount, origin='transaction', identifier=None, source=None):
            source = source or row
            key, name = merchant_identity(row)
            return {'contribution_id': identifier or f"transaction:{row['id']}",
                    'contribution_cents': amount, 'report_month': row['date'][:7],
                    'category': row['category'], 'irregular': row['irregular'],
                    'group_name': row['group_name'], 'origin': origin,
                    'transaction_id': source['id'], 'source_date': source['date'],
                    'description': source['description'], 'account': source['account'],
                    'merchant_key': key, 'merchant_name': name,
                    'original_expense_transaction_id': row['id'] if origin == 'reimbursement' else None}

        for row in rows:
            if spending(row):
                amount = -row['amount_cents'] + allocated_in[row['id']]
                if amount or row['amount_cents'] == 0:
                    result.append(contribution(row, amount))
            for allocation in offset_by_target[row['id']]:
                source = by_id[allocation['incoming_transaction_id']]
                result.append(contribution(row, -allocation['amount_cents'], 'reimbursement',
                    f"reimbursement:{source['id']}:{row['id']}", source))
        if basis == 'actual':
            return result, issues
        annual_ids = {item['transaction_id'] for item in annual}
        billing_starts = {}
        for item in annual:
            billing_starts[item['transaction_id']] = billing_period(item['anchor_date'],
                by_id[item['transaction_id']]['date'], item['coverage_start_month'])
        annual_members = defaultdict(list)
        kept = []
        for item in result:
            target = item['original_expense_transaction_id'] or item['transaction_id']
            if target in annual_ids:
                annual_members[target].append(item)
            else:
                kept.append(item)
        result = kept
        for target, members in annual_members.items():
            if sum(item['contribution_cents'] for item in members) < 0:
                issues.append({'reason': f'Annual charge {target} has negative net expenses; proration requires review.',
                    'irregular': False, 'months': sorted({item['report_month'] for item in members} |
                        {shift_month(billing_starts[target], index) for index in range(12)})})
                result.extend(members)
            else:
                result.extend(prorate_members(members, [shift_month(billing_starts[target], index)
                                                       for index in range(12)], 'annual_allocation'))
        for group in groups:
            members = [item for item in result if item['irregular'] and item['group_name'] == group['name']]
            net = sum(item['contribution_cents'] for item in members)
            categories = defaultdict(int)
            for item in members:
                categories[item['category']] += item['contribution_cents']
            if net < 0 or any(value < 0 for value in categories.values()):
                issues.append({'reason': f"Group {group['id']} has negative net category expenses; proration requires review.",
                    'irregular': True, 'months': sorted({item['report_month'] for item in members} |
                        {f"{group['start_year']:04d}-{index + 1:02d}" for index in range(12)})})
                continue
            result = [item for item in result if not (item['irregular'] and item['group_name'] == group['name'])]
            result.extend(prorate_members(members, [f"{group['start_year']:04d}-{index + 1:02d}"
                                                   for index in range(12)], 'group_allocation'))
            remainder = max(0, group['planned_cents'] - net) if not group['complete'] else 0
            if remainder:
                base_schedule = allocate_cents(net + remainder)
                known_schedule = allocate_cents(net)
                for index, (base, known) in enumerate(zip(base_schedule, known_schedule)):
                    result.append({'contribution_id': f"group:{group['id']}:plan:{index}",
                        'contribution_cents': base - known, 'report_month': f"{group['start_year']:04d}-{index + 1:02d}",
                        'category': None, 'irregular': True, 'group_name': group['name'],
                        'origin': 'unallocated_plan', 'transaction_id': None, 'source_date': None,
                        'description': group['name'], 'account': None, 'merchant_key': None,
                        'merchant_name': None, 'original_expense_transaction_id': None})
        return result, issues

    def legacy_report(self, selected='', include_irregular=False, only_pending=False):
        with self.snapshot() as snapshot:
            rows, groups, allocations, remainders, annual, data, identity, budgets = snapshot
            contributions, issues = self._contributions(rows, groups, allocations, remainders, annual, 'actual')
            categories = defaultdict(int)
            for item in contributions:
                if ((not selected or item['report_month'] == selected)
                        and (include_irregular or not item['irregular'])):
                    categories[item['category']] += item['contribution_cents']
            allocated = defaultdict(int)
            for item in allocations:
                allocated[item['incoming_transaction_id']] += item['amount_cents']
            period_rows = [row for row in rows if not selected or row['date'].startswith(selected + '-')]
            pending = [row for row in period_rows if requires_review(row, allocated[row['id']])]
            coverage = self._coverage(rows, selected, data)
            summary = {key: coverage[key] for key in (
                'unreviewed_count', 'omitted_count', 'unknown_import_count',
                'paypal_unresolved_count', 'paypal_overlap_count', 'paypal_cad_unavailable_count',
                'paypal_native_review_count', 'foreign_rate_unavailable_count')}
            summary.update(categories=dict(categories), total_cents=sum(categories.values()),
                category_review_count=sum(row['kind'] == 'expense' for row in pending),
                incomplete=bool(any(summary.values())), mode='actual',
                paypal_cad_unavailable_by_currency=coverage['paypal_cad_unavailable_by_currency'])
            for value in categories.values():
                integer(value, 'Category cents', -(2**53 - 1))
            return checked_money({'summary': summary, 'transactions': pending if only_pending else period_rows})

    @staticmethod
    def _filters(selected, basis, include_irregular):
        month(selected)
        if not 2 <= int(selected[:4]) <= 9998:
            raise ValueError('Report year must be between 2 and 9998.')
        if basis not in ('actual', 'prorated') or type(include_irregular) is not bool:
            raise ValueError('Use actual or prorated basis and a boolean irregular filter.')

    def dashboard(self, selected, include_irregular=False, basis='actual'):
        self._filters(selected, basis, include_irregular)
        with self.snapshot() as snapshot:
            rows, groups, allocations, remainders, annual, coverage, identity, budgets = snapshot
            contributions, issues = self._contributions(rows, groups, allocations, remainders, annual, basis)
            applicable_issues = [item for item in issues if selected in item['months']
                                 and (include_irregular or not item['irregular'])]
            filtered = [item for item in contributions if include_irregular or not item['irregular']]
            selected_items = [item for item in filtered if item['report_month'] == selected]
            total = sum(item['contribution_cents'] for item in selected_items)
            categories = defaultdict(int)
            merchants = {}
            for item in selected_items:
                if item['category'] is not None:
                    categories[item['category']] += item['contribution_cents']
                if item['merchant_key']:
                    merchant = merchants.setdefault(item['merchant_key'], {
                        'key': item['merchant_key'], 'merchant_name': item['merchant_name'],
                        'total_cents': 0, 'ids': set()})
                    merchant['total_cents'] += item['contribution_cents']
                    merchant['ids'].add(item['transaction_id'])
            top = [dict(key=value['key'], merchant_name=value['merchant_name'], total_cents=value['total_cents'],
                        transaction_count=len(value['ids'])) for value in merchants.values()]
            top.sort(key=lambda item: (-item['total_cents'], item['key']))
            previous = shift_month(selected, -1)
            previous_total = sum(item['contribution_cents'] for item in filtered if item['report_month'] == previous)
            observed = {row['date'][:7] for row in rows}
            evidence_periods = observed | {item['report_month'] for item in contributions}
            targets = next((json.loads(item['category_targets']) for item in budgets if item['month'] == selected), {})
            previous_categories = defaultdict(int)
            regular_categories = defaultdict(int)
            for item in contributions:
                if item['report_month'] == selected and not item['irregular'] and item['category'] is not None:
                    regular_categories[item['category']] += item['contribution_cents']
            for item in filtered:
                if item['report_month'] == previous and item['category'] is not None:
                    previous_categories[item['category']] += item['contribution_cents']
            category_rows = []
            for key in sorted(set(categories) | set(targets)):
                value = categories[key]
                prior = previous_categories[key] if previous in evidence_periods else None
                target = targets.get(key)
                category_rows.append({'category': key, 'total_cents': value,
                    'previous_total_cents': prior, 'difference_cents': value - prior if prior is not None else None,
                    'percent_change': (value - prior) / abs(prior) * 100 if prior else None,
                    'target_cents': target, 'regular_total_cents': regular_categories[key],
                    'target_variance_cents': regular_categories[key] - target if target is not None else None})
            trend = []
            periods = [shift_month(selected, offset) for offset in range(-11, 1)]
            for period in periods:
                value = sum(item['contribution_cents'] for item in filtered if item['report_month'] == period)
                trend.append({'month': period, 'total_cents': value if period in evidence_periods else None,
                              'observed_total_cents': value,
                              'coverage': 'observed' if period in evidence_periods else 'no_observations'})
            series_categories = {item['category'] or 'Unallocated' for item in filtered if item['report_month'] in periods}
            series_categories.update(targets)
            series_totals = defaultdict(int)
            for item in filtered:
                series_totals[(item['category'] or 'Unallocated', item['report_month'])] += item['contribution_cents']
            category_trends = [{'category': key, 'months': [
                {'month': period, 'total_cents': series_totals[key, period] if period in evidence_periods else None,
                 'observed_total_cents': series_totals[key, period],
                 'coverage': 'observed' if period in evidence_periods else 'no_observations'}
                for period in periods]} for key in sorted(series_categories)]
            return checked_money({'scope': {'month': selected, 'include_irregular': include_irregular, 'basis': basis},
                    'workspace_id': self.workspace_id, 'snapshot_id': identity, 'total_cents': total,
                    'categories': category_rows, 'category_trends': category_trends,
                    'budget': Planning(self.ledger).budget(selected),
                    'unallocated_plan_cents': sum(item['contribution_cents'] for item in selected_items
                                                  if item['category'] is None),
                    'top_merchants': top[:10],
                    'comparison': {'previous_month': previous, 'difference_cents': total - previous_total,
                                   'percent_change': ((total - previous_total) / abs(previous_total) * 100
                                                      if previous_total else None), 'comparable': False},
                    'trend': trend, 'coverage': self._coverage(rows, selected, coverage, applicable_issues),
                    'available_months': sorted(observed), 'latest_observed_month': max(observed) if observed else None,
                    'has_observations': selected in observed,
                    'actual_remaining_cents': None,
                    'actual_remaining_unavailable_reason': 'External savings contribution reconciliation is not implemented.'})

    def budget_comparison(self, selected, basis='actual'):
        dashboard = self.dashboard(selected, False, basis)
        budget = dashboard['budget']
        targeted = [row for row in dashboard['categories'] if row['target_cents'] is not None]
        return checked_money(dict(budget, comparison={
            'scope': dashboard['scope'], 'snapshot_id': dashboard['snapshot_id'],
            'workspace_id': dashboard['workspace_id'], 'coverage': dashboard['coverage'],
            'regular_spending_cents': dashboard['total_cents'],
            'targeted_spending_cents': sum(row['regular_total_cents'] for row in targeted),
            'target_total_cents': budget['target_total_cents'],
            'target_variance_cents': sum(row['target_variance_cents'] for row in targeted),
            'categories': [{'category': row['category'], 'spending_cents': row['regular_total_cents'],
                            'target_cents': row['target_cents'], 'variance_cents': row['target_variance_cents']}
                           for row in dashboard['categories']]}))

    def transactions(self, selected, basis='actual', regularity='regular', category=None,
                     merchant=None, offset=0, limit=20, snapshot_id=None):
        if regularity not in ('regular', 'all', 'irregular'):
            raise ValueError('Regularity must be regular, irregular or all.')
        self._filters(selected, basis, regularity != 'regular')
        integer(offset, 'Offset', 0, 1_000_000)
        integer(limit, 'Limit', 1, 100)
        for value in (category, merchant, snapshot_id):
            if value is not None and (not isinstance(value, str) or not value or len(value) > 200):
                raise ValueError('Drill-down filters must be nonempty bounded text.')
        with self.snapshot() as snapshot:
            rows, groups, allocations, remainders, annual, coverage, identity, budgets = snapshot
            if snapshot_id is not None and snapshot_id != identity:
                raise Conflict('Report snapshot changed. Refresh the dashboard.')
            contributions, issues = self._contributions(rows, groups, allocations, remainders, annual, basis)
            items = [item for item in contributions if item['report_month'] == selected
                     and (regularity == 'all' or item['irregular'] == (regularity == 'irregular'))
                     and (category is None or item['category'] == category
                          or (category == 'Unallocated' and item['category'] is None))
                     and (merchant is None or item['merchant_key'] == merchant)]
            items.sort(key=lambda item: (item['source_date'] or '', item['contribution_id']), reverse=True)
            return checked_money({'workspace_id': self.workspace_id, 'snapshot_id': identity,
                    'scope': {'month': selected, 'basis': basis, 'regularity': regularity,
                              'category': category, 'merchant': merchant},
                    'total': len(items), 'total_cents': sum(item['contribution_cents'] for item in items),
                    'offset': offset, 'limit': limit, 'items': items[offset:offset + limit]})
