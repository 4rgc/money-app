import csv
import io
import unittest

from money.paypal import HEADERS, parse


def statement(rows):
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=HEADERS)
    writer.writeheader()
    writer.writerows(rows)
    return output.getvalue()


def row(kind, status, currency, amount, *, name='Merchant', date='11/24/2026',
        time='10:00:00', timezone='PST', total=None):
    return dict(zip(HEADERS, [
        date, time, timezone, name, kind, status, currency, str(amount), '0.00',
        str(total if total is not None else amount), '', '', '', 'id-not-unique', '',
    ]))


class PayPalInterpretationTests(unittest.TestCase):
    def test_completed_cad_purchase_and_pending_funding_are_separate(self):
        result = parse(statement([
            row('PreApproved Payment Bill User Payment', 'Completed', 'CAD', '-19.95'),
            row('Bank Deposit to PP Account ', 'Pending', 'CAD', '19.95'),
        ]))
        self.assertEqual(len(result['rows']), 2)
        self.assertEqual(result['groups'][0]['kind'], 'purchase')
        self.assertEqual(result['groups'][0]['amount_cents'], -1995)
        self.assertEqual(result['groups'][0]['source_rows'], [2, 3])

    def test_foreign_purchase_uses_exact_cad_conversion_and_timezone(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'USD', '-12.00'),
            row('General Currency Conversion', 'Completed', 'CAD', '-16.41'),
            row('General Currency Conversion', 'Completed', 'USD', '12.00'),
        ]))
        self.assertEqual(result['groups'][0]['amount_cents'], -1641)
        self.assertEqual(result['groups'][0]['kind'], 'purchase')

    def test_foreign_refund_uses_its_own_conversion(self):
        result = parse(statement([
            row('Payment Refund', 'Completed', 'USD', '12.00'),
            row('General Currency Conversion', 'Completed', 'USD', '-12.00'),
            row('General Currency Conversion', 'Completed', 'CAD', '15.87'),
        ]))
        self.assertEqual((result['groups'][0]['kind'], result['groups'][0]['amount_cents']),
                         ('refund', 1587))

    def test_unknown_other_and_missing_conversion_remain_unresolved(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'USD', '-12.00'),
            row('Other', 'Completed', 'USD', '12.00'),
        ]))
        self.assertEqual(result['groups'][0]['status'], 'unresolved')

    def test_same_instant_distinct_purchases_do_not_collapse(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00', name='A'),
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00', name='B'),
        ]))
        self.assertEqual(result['groups'][0]['status'], 'unresolved')
        self.assertEqual(result['groups'][0]['source_rows'], [2, 3])

    def test_same_timestamp_funding_collision_is_not_collapsed(self):
        result = parse(statement([
            row('Bank Deposit to PP Account', 'Completed', 'CAD', '5.00'),
            row('Bank Deposit to PP Account', 'Completed', 'CAD', '5.00'),
        ]))
        self.assertEqual(result['groups'][0]['status'], 'unresolved')
        self.assertEqual(len(result['groups'][0]['source_rows']), 2)

    def test_source_timezone_is_part_of_timestamp_identity(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00', timezone='PST'),
            row('Express Checkout Payment', 'Completed', 'CAD', '-6.00', timezone='PDT'),
        ]))
        self.assertEqual(len(result['groups']), 2)

    def test_rejects_unsupported_header_and_fractional_minor_unit(self):
        with self.assertRaisesRegex(ValueError, 'headers'):
            parse('Date,Amount\n')
        with self.assertRaisesRegex(ValueError, 'Row 2'):
            parse(statement([row('Express Checkout Payment', 'Completed', 'JPY', '1.5')]))

    def test_extra_unrecognized_row_prevents_purchase_resolution(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00'),
            row('Other', 'Completed', 'CAD', '5.00'),
        ]))
        self.assertEqual(result['groups'][0]['status'], 'unresolved')

    def test_foreign_conversion_must_exactly_cancel_foreign_and_match_funding(self):
        missing_foreign = parse(statement([
            row('Express Checkout Payment', 'Completed', 'USD', '-12.00'),
            row('General Currency Conversion', 'Completed', 'CAD', '-16.41'),
            row('General Currency Conversion', 'Completed', 'USD', '11.99'),
        ]))
        self.assertEqual(missing_foreign['groups'][0]['status'], 'unresolved')
        wrong_funding = parse(statement([
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00'),
            row('Bank Deposit to PP Account ', 'Pending', 'CAD', '4.99'),
        ]))
        self.assertEqual(wrong_funding['groups'][0]['status'], 'unresolved')

    def test_nonzero_fee_is_unresolved_not_guessed(self):
        source_row = row('Express Checkout Payment', 'Completed', 'CAD', '-5.00')
        source_row['Fees'] = '0.01'
        source_row['Total'] = '-4.99'
        result = parse(statement([source_row]))
        self.assertEqual(result['groups'][0]['status'], 'unresolved')

    def test_malformed_decimal_and_nonfinite_values_are_rejected(self):
        for amount in ('1,2.00', 'NaN', 'Infinity'):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                parse(statement([row('Express Checkout Payment', 'Completed', 'CAD', amount)]))

    def test_original_rows_include_source_headers_and_physical_line(self):
        result = parse(statement([
            row('Express Checkout Payment', 'Completed', 'CAD', '-5.00', name='line one\nline two'),
            row('Express Checkout Payment', 'Completed', 'CAD', '-6.00', date='11/25/2026'),
        ]))
        self.assertEqual(result['groups'][0]['rows'][0]['source_row'], 2)
        self.assertEqual(result['groups'][1]['rows'][0]['source_row'], 4)

    def test_only_supported_authorization_lifecycle_excludes_other(self):
        authorization = row('General Authorization', 'Pending', 'CAD', '-8.00',
                            name='Cafe')
        authorization['Transaction ID'] = 'auth-1'
        void = row('Void of Authorization', 'Reversed', 'CAD', '-8.00',
                   date='11/25/2026', name='Cafe')
        void['Transaction ID'] = 'auth-1'
        other = row('Other', 'Completed', 'CAD', '-8.00',
                    date='11/25/2026', name='Cafe')
        other['Transaction ID'] = 'other-1'
        result = parse(statement([authorization, void, other]))
        self.assertEqual([group['kind'] for group in result['groups']],
                         ['bookkeeping', 'bookkeeping'])
        self.assertTrue(all(group['status'] == 'resolved' for group in result['groups']))

    def test_denied_withdrawal_reversal_is_bookkeeping_not_settlement(self):
        withdrawal = row('User Initiated Withdrawal', 'Pending', 'CAD', '-9.00')
        withdrawal['Transaction ID'] = 'withdrawal-1'
        denied = row('Reversal of ACH Withdrawal Transaction', 'Denied',
                     'CAD', '9.00', date='11/25/2026')
        denied['Transaction ID'] = 'withdrawal-1'
        deposit = row('Reversal of ACH Deposit', 'Completed', 'CAD', '-9.00',
                      date='11/25/2026')
        deposit['Transaction ID'] = 'deposit-reversal-1'
        result = parse(statement([withdrawal, denied, deposit]))
        reversal = result['groups'][1]
        self.assertEqual(reversal['kind'], 'bookkeeping')
        self.assertEqual(reversal['status'], 'resolved')
        self.assertFalse(any(event.get('settlement_eligible')
                             for event in reversal['events']))


if __name__ == '__main__':
    unittest.main()
