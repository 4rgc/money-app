import itertools
import random
import tempfile
import unittest
from pathlib import Path

from money.ledger import Ledger
from money.paypal import parse
from money.paypal_reprocessing import PayPalReprocessing
from test_paypal_reprocessing import import_legacy_group
from test_paypal_workflow import paypal_csv, pp_row


SEED = 20261125


def units(value, currency):
    if currency == 'JPY':
        return str(value)
    return ('-' if value < 0 else '') + f'{abs(value) // 100}.{abs(value) % 100:02d}'


def cases():
    rng = random.Random(SEED)
    combinations = itertools.product(
        ('purchase', 'refund'), ('CAD', 'USD', 'JPY', 'EUR', 'GBP'),
        (None, 'Pending', 'Completed'),
        (None, ('Pending', 'source'), ('Completed', 'source'), ('Pending', 'CAD'), ('Completed', 'CAD')))
    for index, (kind, currency, funding_status, authorization) in enumerate(combinations):
        if kind == 'refund' and authorization is not None:
            continue
        if currency == 'CAD' and authorization is not None and authorization[1] == 'CAD':
            continue
        source_minor, cad = rng.randrange(113, 90001), rng.randrange(131, 19001)
        if source_minor == cad:
            cad += 1
        signed = -cad if kind == 'purchase' else cad
        foreign = -source_minor if kind == 'purchase' else source_minor
        name = f'Fictional generated {index} atelier'
        day = index % 27 + 1
        def row(role, status, curr, amount, role_name=None):
            return pp_row(role, status, curr, units(amount, curr),
                name=role_name or name, date=f'06/{day:02d}/2026',
                time=f'{index % 23:02d}:17:31', timezone='UTC',
                transaction_id=f'fictional-{SEED}-{index}-{role}')
        merchant_amount = signed if currency == 'CAD' else foreign
        rows = [row('Express Checkout Payment' if kind == 'purchase' else 'Payment Refund',
                    'Completed', currency, merchant_amount)]
        if currency != 'CAD':
            rows.extend([
                row('General Currency Conversion', 'Completed', currency, -foreign),
                row('General Currency Conversion', 'Completed', 'CAD', signed),
            ])
        funding = None
        if funding_status is not None:
            funding = -signed if kind == 'purchase' else -rng.randrange(1, cad + 1)
            rows.append(row('General Card Deposit' if kind == 'purchase' else 'General Card Withdrawal',
                funding_status, 'CAD', funding, role_name=f'Fictional generated issuer {index}'))
        if authorization is not None:
            auth_currency = 'CAD' if authorization[1] == 'CAD' else currency
            rows.append(row('General Authorization', authorization[0], auth_currency,
                            signed if auth_currency == 'CAD' else merchant_amount))
        yield {'index': index, 'kind': kind, 'currency': currency, 'amount': signed, 'rows': rows,
               'funding': funding, 'funding_status': funding_status, 'date': f'2026-06-{day:02d}'}


class GeneratedPayPalTests(unittest.TestCase):
    def test_seeded_role_status_currency_combinations_conserve_economics_and_account_for_every_row(self):
        rng = random.Random(SEED)
        count = 0
        for case in cases():
            for permutation in range(5):
                rows = list(case['rows'])
                rng.shuffle(rows)
                with self.subTest(seed=SEED, case=case['index'], permutation=permutation):
                    result = parse(paypal_csv(rows))
                    self.assertEqual(len(result['groups']), 1)
                    group = result['groups'][0]
                    self.assertEqual(group['status'], 'resolved', group['reason'])
                    merchants = [event for event in group['events'] if event['kind'] in ('purchase', 'refund')]
                    self.assertEqual([(event['kind'], event['amount_cents'], event['date']) for event in merchants],
                                     [(case['kind'], case['amount'], case['date'])])
                    used = [number for event in group['events'] for number in event['evidence']]
                    self.assertEqual(sorted(used), group['source_rows'])
                    self.assertEqual(len(used), len(set(used)))
                    funding = [event for event in group['events'] if event['kind'] == 'funding']
                    self.assertEqual(len(funding), int(case['funding'] is not None))
                    if funding:
                        self.assertEqual(funding[0]['amount_cents'], case['funding'])
                        self.assertEqual(funding[0]['settlement_eligible'],
                            case['funding_status'] == 'Completed' or case['kind'] == 'purchase')
                    count += 1
        self.assertEqual(count, 420)

    def test_seeded_missing_conflicting_unknown_and_duplicate_evidence_abstain_without_guessed_cost(self):
        for case in cases():
            if case['currency'] == 'CAD':
                continue
            original = case['rows']
            missing = [row for row in original if not (row['Type'] == 'General Currency Conversion'
                                                       and row['Currency'] == 'CAD')]
            duplicate_cad = original + [dict(next(row for row in original if
                row['Type'] == 'General Currency Conversion' and row['Currency'] == 'CAD'))]
            unknown = original + [dict(original[0], Type='Fictional unknown lifecycle', Status='Completed')]
            bad_conversion = [dict(row) for row in original]
            foreign_leg = next(row for row in bad_conversion if row['Type'] == 'General Currency Conversion'
                               and row['Currency'] == case['currency'])
            foreign_leg['Amount'] = foreign_leg['Total'] = units(1, case['currency'])
            for label, rows in (('missing', missing), ('duplicate CAD', duplicate_cad),
                                ('unknown', unknown), ('conflicting foreign', bad_conversion),
                                ('competing merchant', original + [dict(original[0], **{'Transaction ID': 'fictional-competing-merchant'})])):
                with self.subTest(seed=SEED, case=case['index'], variant=label):
                    group = parse(paypal_csv(rows))['groups'][0]
                    self.assertEqual(group['status'], 'unresolved')
                    self.assertIsNone(group['amount_cents'])
                    self.assertEqual(group['events'], [])
                    self.assertEqual(len(group['rows']), len(rows))

    def test_generated_legacy_reprocessing_overlaps_partial_evidence_and_manual_decisions_remain_once_only(self):
        selected = list(cases())[::5]
        for case in selected:
            with self.subTest(seed=SEED, case=case['index']), tempfile.TemporaryDirectory(dir='/tmp/opencode') as directory:
                ledger = Ledger(Path(directory) / 'fictional-generated.sqlite')
                try:
                    account = ledger.create_account('Fictional generated PayPal', 'a' * 32, 'paypal')['account']
                    if case['currency'] != 'CAD':
                        partial = [row for row in case['rows'] if row['Type'] != 'General Currency Conversion']
                        preview = ledger.preview(paypal_csv(partial), account_id=account['id'],
                            mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
                        ledger.commit(preview['token'], [0])
                        self.assertEqual(ledger.transactions(), [])
                    group = import_legacy_group(ledger, account, case['rows'])
                    matched_bank = case['funding'] is not None and (
                        case['funding_status'] == 'Completed' or case['kind'] == 'purchase')
                    if matched_bank:
                        bank_preview = ledger.preview(
                            'Date,Description,Amount\n'
                            f'{case["date"]},Fictional generated PayPal bank,{units(-case["funding"], "CAD")}\n',
                            'Fictional generated bank', {})
                        ledger.commit(bank_preview['token'], [0])
                        bank = next(row for row in ledger.transactions() if row['account'] == 'Fictional generated bank')
                        ledger.update(bank['id'], {'kind': 'paypal_transfer', 'category': 'Other',
                                                  'irregular': False, 'group_name': ''})
                    raw = [tuple(row) for row in ledger.db.execute('SELECT * FROM imports ORDER BY id')]
                    service = PayPalReprocessing(ledger, 'fictional-generated-workspace')
                    preview = service.preview([group])
                    saved = service.apply(group_ids=[group], interpretation_version=preview['interpretation_version'],
                        preview_token=preview['preview_token'], operation_id='b' * 32, confirm=True)
                    self.assertEqual(saved['result']['resolved'], 1)
                    merchant = next(row for row in ledger.transactions() if row['account'] == account['name'])
                    self.assertEqual(merchant['amount_cents'], case['amount'])
                    self.assertEqual(ledger.db.execute('SELECT count(*) FROM paypal_funding_matches').fetchone()[0], int(matched_bank))
                    self.assertEqual([tuple(row) for row in ledger.db.execute('SELECT * FROM imports ORDER BY id')], raw)
                    ledger.update(merchant['id'], {'kind': 'expense', 'category': 'Shopping',
                        'irregular': True, 'group_name': 'Fictional generated trip'})
                    protected = ledger.transactions()
                    overlap = ledger.preview(paypal_csv(list(reversed(case['rows']))), account_id=account['id'],
                        mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
                    if not overlap['already_imported']:
                        ledger.commit(overlap['token'], [0])
                    repeated = service.preview([group])
                    service.apply(group_ids=[group], interpretation_version=repeated['interpretation_version'],
                        preview_token=repeated['preview_token'], operation_id='c' * 32, confirm=True)
                    self.assertEqual(ledger.transactions(), protected)
                    self.assertEqual(ledger.report(include_irregular=True)['summary']['total_cents'], -case['amount'])
                    self.assertEqual(ledger.paypal_problems()['problems'], [])
                finally:
                    ledger.db.close()
