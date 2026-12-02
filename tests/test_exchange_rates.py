import io
import json
import socket
import sqlite3
import unittest
from datetime import date, datetime, timedelta, timezone
from fractions import Fraction
from unittest.mock import Mock
from urllib.error import URLError

from money.exchange_rates import (
    BankOfCanadaProvider, ExchangeRates, HOLIDAY_URL, MAX_RESPONSE_BYTES, NoRateRedirects,
    holiday_applies, parse_holidays,
)
from money.ledger import Ledger


SERIES = {'FXUSDCAD': ('USD', '1.36'), 'FXEURCAD': ('EUR', '1.70'),
          'FXGBPCAD': ('GBP', '1.91'), 'FXJPYCAD': ('JPY', '0.0091')}


def public_payload(end=date(2017, 1, 6), start=date(2017, 1, 3), skip=()):
    observations = []
    day = start
    while day <= end:
        if day.weekday() < 5 and day.isoformat() not in skip:
            observations.append(dict(d=day.isoformat(), **{
                series: {'v': rate} for series, (_, rate) in SERIES.items()}))
        day += timedelta(days=1)
    return {
        'seriesDetail': {series: {'label': currency + '/CAD', 'dateFormat': 'daily',
            'metadata': {'frequency': 'Business daily'}}
            for series, (currency, _) in SERIES.items()},
        'observations': observations,
    }


class Response(io.BytesIO):
    status = 200
    headers = {'Content-Type': 'application/json'}


class ICSResponse(Response):
    headers = {'Content-Type': 'text/calendar; charset=utf-8'}


def ics(*events, fold=False):
    """Each event is (uid, DTSTART value, summary, description or None)."""
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fictional//Holidays//EN']
    for uid, start, summary, description in events:
        lines += ['BEGIN:VEVENT', f'UID:{uid}', f'DTSTART:{start}', f'SUMMARY:{summary}']
        if description is not None:
            lines.append(f'DESCRIPTION:{description}')
        lines.append('END:VEVENT')
    lines.append('END:VCALENDAR')
    return ('\r\n'.join(lines) + '\r\n').encode()


NATIONAL = 'National holiday'
ONTARIO = 'Provincial holiday: Alberta, British Columbia, Nova Scotia and Ontario'
QUEBEC = 'Provincial holiday: Quebec'


class ExchangeRateTests(unittest.TestCase):
    def setUp(self):
        self.ledger = Ledger(':memory:')
        self.addCleanup(self.ledger.db.close)
        self.rates_body = json.dumps(public_payload()).encode()
        self.holiday_body = ics(('fictional-new-year', '20170102T150000Z', 'Fictional New Year', NATIONAL))

        def route(request, timeout):
            if request.full_url == HOLIDAY_URL:
                return ICSResponse(self.holiday_body)
            return Response(self.rates_body)
        self.open = Mock(side_effect=route)
        self.provider = BankOfCanadaProvider(clock=lambda: date(2017, 1, 9), open_url=self.open)
        self.cache = ExchangeRates(self.ledger.db, provider=self.provider,
            clock=lambda: datetime(2017, 1, 9, 18, tzinfo=timezone.utc))

    def test_fixed_public_bulk_request_contains_no_financial_lookup_parameters(self):
        account = self.ledger.create_account('Fictional private account marker', 'a' * 32)['account']
        preview = self.ledger.preview(
            'Date,Description,Amount\n2017-01-04,Fictional private description marker,-164.93\n',
            account_id=account['id'], mapping={})
        self.ledger.commit(preview['token'], [0])
        self.assertTrue(self.cache.refresh()['refreshed'])
        self.assertEqual(self.open.call_count, 2)
        request = self.open.call_args_list[0].args[0]
        holiday_request = self.open.call_args_list[1].args[0]
        self.assertEqual(holiday_request.full_url, HOLIDAY_URL)
        self.assertIsNone(holiday_request.data)
        self.assertEqual(self.open.call_args_list[1].kwargs, {'timeout': 10})
        for sent in (request, holiday_request):
            self.assertNotIn('marker', str(sent.header_items()) + sent.full_url)
            self.assertNotIn('2017-01-04', sent.full_url)
            self.assertNotIn('164.93', sent.full_url)
        self.assertEqual(request.full_url,
            'https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json'
            '?start_date=2017-01-01&end_date=2017-01-09')
        self.assertEqual(self.open.call_args_list[0].kwargs, {'timeout': 10})
        self.assertIsNone(request.data)
        self.assertNotIn('marker', str(request.header_items()))
        self.assertNotIn('2017-01-04', request.full_url)
        self.assertNotIn('164.93', request.full_url)

    def test_local_direct_inverse_cross_and_same_currency_lookup_are_exact_and_read_only(self):
        self.cache.refresh()
        before = list(self.ledger.db.iterdump())
        for base, quote, expected in (
                ('USD', 'CAD', Fraction(34, 25)), ('CAD', 'USD', Fraction(25, 34)),
                ('EUR', 'USD', Fraction(5, 4)), ('JPY', 'CAD', Fraction(91, 10000)),
                ('USD', 'USD', Fraction(1))):
            with self.subTest(base=base, quote=quote):
                result = self.cache.lookup(base, quote, '2017-01-06')
                self.assertEqual(result['status'], 'available')
                self.assertEqual(Fraction(int(result['rate_numerator']), int(result['rate_denominator'])), expected)
                self.assertEqual(result['requested_date'], '2017-01-06')
                self.assertFalse(result['used_preceding_business_day'])
        self.assertEqual(self.open.call_count, 2)
        self.assertEqual(list(self.ledger.db.iterdump()), before)

    def test_weekend_holiday_and_actual_publication_dates_remain_explicit(self):
        self.rates_body = json.dumps(public_payload(date(2017, 4, 17), skip=('2017-04-14',))).encode()
        self.provider.clock = lambda: date(2017, 4, 18)
        self.cache.refresh()
        for day in ('2017-04-14', '2017-04-15', '2017-04-16'):
            result = self.cache.lookup('USD', 'CAD', day)
            self.assertEqual(result['rate_date'], '2017-04-13')
            self.assertTrue(result['used_preceding_business_day'])
        monday = self.cache.lookup('USD', 'CAD', '2017-04-17')
        self.assertEqual(monday['rate_date'], '2017-04-17')
        self.assertFalse(monday['used_preceding_business_day'])
        good_friday = self.cache.lookup('USD', 'CAD', '2017-04-14')
        self.assertEqual((good_friday['requested_date'], good_friday['rate_date'],
                          good_friday['fallback_basis']), ('2017-04-14', '2017-04-13', 'published_series'))

    def test_dates_outside_the_published_record_stay_unavailable(self):
        self.cache.refresh()
        result = self.cache.lookup('USD', 'CAD', '2017-01-09')
        self.assertEqual((result['status'], result['reason'], result['rate_date']),
                         ('unavailable', 'not_yet_published', None))
        result = self.cache.lookup('USD', 'CAD', '2017-01-01')
        self.assertEqual((result['status'], result['reason']), ('unavailable', 'no_observation'))
        with self.assertRaises(ValueError):
            self.cache.lookup('ZZZ', 'CAD', '2017-01-06')
        with self.assertRaises(ValueError):
            self.cache.lookup('USD', 'CAD', '20170106')

    def test_past_weekday_closure_uses_the_preceding_published_day_and_records_both_dates(self):
        self.rates_body = json.dumps(public_payload(
            date(2022, 9, 21), start=date(2022, 9, 16), skip=('2022-09-19',))).encode()
        self.provider.clock = lambda: date(2022, 9, 22)
        self.cache.refresh()
        result = self.cache.lookup('USD', 'CAD', '2022-09-19')
        self.assertEqual((result['status'], result['requested_date'], result['rate_date'],
                          result['used_preceding_business_day'], result['fallback_basis']),
                         ('available', '2022-09-19', '2022-09-16', True, 'published_series'))
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2022-09-20')['rate_date'], '2022-09-20')

    def test_a_run_of_missing_days_longer_than_seven_is_not_silently_bridged(self):
        skipped = ('2017-01-05', '2017-01-06', '2017-01-09', '2017-01-10', '2017-01-11',
                   '2017-01-12', '2017-01-13')
        self.rates_body = json.dumps(public_payload(date(2017, 1, 17), skip=skipped)).encode()
        self.provider.clock = lambda: date(2017, 1, 18)
        self.cache.refresh()
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-11')['rate_date'], '2017-01-04')
        for day in ('2017-01-12', '2017-01-13'):
            result = self.cache.lookup('USD', 'CAD', day)
            self.assertEqual((result['status'], result['reason'], result['rate_date']),
                             ('unavailable', 'publication_gap', None))

    def feed(self, *events):
        self.holiday_body = ics(*events)
        result = self.cache.refresh()
        self.assertTrue(result['holidays']['refreshed'], result)
        return result

    def test_dates_after_the_latest_rate_use_only_official_applicable_holidays(self):
        self.feed(('fictional-national', '20170109T150000Z', 'Fictional National Day', NATIONAL),
                  ('fictional-ontario', '20170110T150000Z', 'Fictional Ontario Day', ONTARIO),
                  ('fictional-quebec', '20170111T150000Z', 'Fictional Quebec Day', QUEBEC))
        for day in ('2017-01-07', '2017-01-08', '2017-01-09', '2017-01-10'):
            result = self.cache.lookup('USD', 'CAD', day)
            with self.subTest(day=day):
                self.assertEqual((result['status'], result['rate_date'], result['used_preceding_business_day'],
                                  result['fallback_basis']), ('available', '2017-01-06', True, 'official_holiday_calendar'))
        self.assertEqual(len(self.cache.lookup('USD', 'CAD', '2017-01-10')['holiday_ids']), 2)
        for day in ('2017-01-11', '2017-01-12'):
            result = self.cache.lookup('USD', 'CAD', day)
            with self.subTest(day=day):
                self.assertEqual((result['status'], result['reason']), ('unavailable', 'not_yet_published'))

    def test_quebec_only_and_undescribed_holidays_do_not_close_the_head_office(self):
        self.feed(('fictional-quebec', '20170109T150000Z', 'Fictional Quebec Day', QUEBEC),
                  ('fictional-bare', '20170110T150000Z', 'Fictional Bare Day', None))
        for day in ('2017-01-09', '2017-01-10'):
            self.assertEqual(self.cache.lookup('USD', 'CAD', day)['reason'], 'not_yet_published')
        self.assertFalse(holiday_applies('Provincial holiday: Quebec'))
        self.assertFalse(holiday_applies(''))
        self.assertTrue(holiday_applies('Provincial holiday: Alberta, British Columbia, Nova Scotia and Ontario'))
        self.assertTrue(holiday_applies('National holiday'))

    def test_without_a_holiday_feed_weekdays_after_the_latest_rate_are_unavailable(self):
        real = self.open.side_effect
        self.open.side_effect = lambda request, timeout: (
            (_ for _ in ()).throw(URLError('fictional feed offline')) if request.full_url == HOLIDAY_URL
            else real(request, timeout))
        result = self.cache.refresh()
        self.assertTrue(result['refreshed'])
        self.assertFalse(result['holidays']['refreshed'])
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-09')['reason'], 'not_yet_published')
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-07')['rate_date'], '2017-01-06')

    def test_holiday_failure_keeps_the_rate_refresh_and_is_reported_separately(self):
        real = self.open.side_effect
        for name, failure in (
                ('timeout', socket.timeout('fictional timeout')), ('url', URLError('fictional')),
                ('size', b'x' * (MAX_RESPONSE_BYTES + 1)), ('type', Response(ics())),
                ('allowlist', 'https://example.invalid/fictional'), ('status', 500), ('junk', b'not a calendar')):
            with self.subTest(failure=name):
                db = Ledger(':memory:')
                self.addCleanup(db.db.close)
                cache = ExchangeRates(db.db, provider=self.provider,
                                      clock=lambda: datetime(2017, 1, 9, 18, tzinfo=timezone.utc))
                def route(request, timeout, failure=failure):
                    if request.full_url != HOLIDAY_URL:
                        return real(request, timeout)
                    if isinstance(failure, Exception):
                        raise failure
                    if isinstance(failure, Response):
                        return failure
                    response = ICSResponse(failure if isinstance(failure, bytes) else ics())
                    if failure == 500:
                        response.status = 500
                    elif isinstance(failure, str):
                        response.geturl = lambda: failure
                    return response
                self.open.side_effect = route
                result = cache.refresh()
                self.assertEqual((result['refreshed'], result['error']), (True, None))
                self.assertEqual((result['holidays']['refreshed'], result['holidays']['changed']), (False, False))
                self.assertIn('holidays could not be refreshed', result['holidays']['error'])
                self.assertEqual(result['cache']['holiday_error'], result['holidays']['error'])
                self.assertTrue(result['cache']['available'])
                self.assertFalse(result['cache']['holidays_available'])
                self.assertNotIn('fictional', json.dumps(result))
                self.assertEqual(db.db.execute('SELECT count(*) FROM fx_holidays').fetchone()[0], 0)

    def test_holiday_feed_versions_accumulate_and_the_union_is_the_record(self):
        first = self.feed(('fictional-a', '20170109T150000Z', 'Fictional A', NATIONAL))
        self.assertTrue(first['holidays']['changed'])
        self.assertFalse(self.feed(('fictional-a', '20170109T150000Z', 'Fictional A', NATIONAL))['holidays']['changed'])
        second = self.feed(('fictional-b', '20170110T150000Z', 'Fictional B', NATIONAL))
        self.assertTrue(second['holidays']['changed'])
        counts = [self.ledger.db.execute(f'SELECT count(*) FROM {t}').fetchone()[0]
                  for t in ('fx_holiday_batches', 'fx_holidays')]
        self.assertEqual(counts, [2, 2])
        status = second['cache']
        self.assertEqual((status['holiday_first_date'], status['holiday_last_date'], status['holiday_count']),
                         ('2017-01-09', '2017-01-10', 2))
        self.assertEqual(status['holidays_retrieved_at'], '2017-01-09T18:00:00+00:00')
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-10')['rate_date'], '2017-01-06')
        with self.assertRaises(sqlite3.IntegrityError), self.ledger.db:
            self.ledger.db.execute('DELETE FROM fx_holidays')

    def test_calendar_parser_unfolds_unescapes_and_uses_ottawa_dates(self):
        body = (b'\xef\xbb\xbfBEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:fictional-1\r\n'
                b'DTSTART:20261225T195700Z\r\nSUMMARY:Fictional\r\n  Day\\, long\r\n'
                b'DESCRIPTION:Provincial holiday: Ontario\\nand more\r\n'
                b'BEGIN:VALARM\r\nUID:ignored\r\nEND:VALARM\r\nEND:VEVENT\r\n'
                b'BEGIN:VEVENT\r\nUID:fictional-2\r\nDTSTART:20270102T020000Z\r\nSUMMARY:Late\r\nEND:VEVENT\r\n'
                b'BEGIN:VEVENT\nUID:fictional-3\nDTSTART;VALUE=DATE:20270301\nSUMMARY:Dated\nEND:VEVENT\n'
                b'END:VCALENDAR\r\n')
        events = {e['uid']: e for e in parse_holidays(body)}
        self.assertEqual(events['fictional-1'], {
            'uid': 'fictional-1', 'date': '2026-12-25', 'summary': 'Fictional Day, long',
            'description': 'Provincial holiday: Ontario\nand more'})
        self.assertEqual(events['fictional-2']['date'], '2027-01-01')
        self.assertEqual(events['fictional-2']['description'], '')
        self.assertEqual(events['fictional-3']['date'], '2027-03-01')

    def test_calendar_parser_rejects_malformed_or_incomplete_input(self):
        good = ics(('fictional', '20261225T195700Z', 'Fictional', NATIONAL)).decode()
        for name, body in {
                'empty': '', 'json': '{}', 'no events': 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n',
                'missing uid': good.replace('UID:fictional\r\n', ''),
                'missing start': good.replace('DTSTART:20261225T195700Z\r\n', ''),
                'missing summary': good.replace('SUMMARY:Fictional\r\n', ''),
                'bad date': good.replace('20261225T195700Z', '20261325T195700Z'),
                'bad format': good.replace('20261225T195700Z', 'Christmas'),
                'unbalanced': good.replace('END:VEVENT\r\n', ''),
                'unterminated': good.replace('END:VCALENDAR\r\n', ''),
                'no colon': good.replace('SUMMARY:Fictional', 'SUMMARY Fictional'),
                'repeated': good.replace('SUMMARY:Fictional\r\n', 'SUMMARY:A\r\nSUMMARY:B\r\n'),
                'leading fold': ' folded\r\n' + good,
                'year': good.replace('20261225T195700Z', '19001225T195700Z'),
                'not utf8': '\udcff'}.items():
            with self.subTest(case=name):
                with self.assertRaises(ValueError):
                    parse_holidays(body.encode('utf-8', 'surrogateescape'))
        conflict = good.replace('END:VCALENDAR', good.split('BEGIN:VEVENT')[1]
                                .join(['BEGIN:VEVENT', '']).replace('Fictional', 'Other') + 'END:VCALENDAR')
        with self.assertRaises(ValueError):
            parse_holidays(conflict.encode())

    def test_failed_refresh_preserves_valid_offline_cache_and_versions(self):
        self.cache.refresh()
        before = list(self.ledger.db.iterdump())
        old = self.cache.lookup('USD', 'CAD', '2017-01-06')
        self.open.side_effect = URLError('fictional network unavailable')
        failed = self.cache.refresh()
        self.assertFalse(failed['refreshed'])
        self.assertTrue(failed['cache']['available'])
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-06'), old)
        self.assertEqual(list(self.ledger.db.iterdump()), before)

    def test_provider_revisions_preserve_referenced_observations_and_identical_refresh_is_noop(self):
        self.cache.refresh()
        old = self.cache.lookup('USD', 'CAD', '2017-01-06')
        before = list(self.ledger.db.iterdump())
        self.assertFalse(self.cache.refresh()['changed'])
        self.assertEqual(list(self.ledger.db.iterdump()), before)
        payload = public_payload()
        payload['observations'][-1]['FXUSDCAD']['v'] = '1.37'
        self.rates_body = json.dumps(payload).encode()
        self.assertTrue(self.cache.refresh()['changed'])
        new = self.cache.lookup('USD', 'CAD', '2017-01-06')
        self.assertNotEqual(new['observation_ids'], old['observation_ids'])
        row = self.ledger.db.execute('SELECT rate_decimal FROM fx_rate_observations WHERE id=?',
                                     (old['observation_ids'][0],)).fetchone()
        self.assertEqual(row[0], '1.36')
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM fx_rate_batches').fetchone()[0], 2)

    def test_malformed_partial_duplicate_and_oversized_payloads_cannot_replace_cache(self):
        self.cache.refresh()
        before = list(self.ledger.db.iterdump())
        for mutation in ('nan', 'negative', 'duplicate', 'wrong_units'):
            payload = public_payload()
            if mutation == 'nan':
                payload['observations'][0]['FXUSDCAD']['v'] = 'NaN'
            elif mutation == 'negative':
                payload['observations'][0]['FXUSDCAD']['v'] = '-1.36'
            elif mutation == 'duplicate':
                payload['observations'].append(payload['observations'][0])
            else:
                payload['seriesDetail']['FXUSDCAD']['label'] = 'CAD/USD'
            with self.subTest(mutation=mutation):
                self.rates_body = json.dumps(payload).encode()
                self.assertFalse(self.cache.refresh()['refreshed'])
                self.assertEqual(list(self.ledger.db.iterdump()), before)
        self.rates_body = b'x' * (MAX_RESPONSE_BYTES + 1)
        self.assertFalse(self.cache.refresh()['refreshed'])
        self.assertEqual(list(self.ledger.db.iterdump()), before)

    def test_publication_is_atomic_on_storage_failure_and_refuses_financial_write_context(self):
        self.ledger.db.execute('''CREATE TRIGGER fictional_rate_failure BEFORE INSERT ON fx_rate_observations
            WHEN NEW.series='FXEURCAD' BEGIN SELECT RAISE(ABORT,'fictional rate failure'); END''')
        self.assertFalse(self.cache.refresh()['refreshed'])
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM fx_rate_batches').fetchone()[0], 0)
        self.assertEqual(self.ledger.db.execute('SELECT count(*) FROM fx_rate_observations').fetchone()[0], 0)
        self.ledger.db.execute('DROP TRIGGER fictional_rate_failure')
        with self.ledger.db:
            self.ledger.db.execute('BEGIN IMMEDIATE')
            count = self.open.call_count
            with self.assertRaises(ValueError):
                self.cache.refresh()
            self.assertEqual(self.open.call_count, count)

    def test_redirects_are_not_a_path_to_arbitrary_hosts(self):
        with self.assertRaises(URLError):
            NoRateRedirects().redirect_request(None, None, 302, 'redirect', {},
                                               'http://127.0.0.1/private')

    def refused(self, response=None, error=None):
        before = list(self.ledger.db.iterdump())
        if error:
            self.open.side_effect = error
        else:
            self.open.side_effect = lambda request, timeout: response
        result = self.cache.refresh()
        self.assertFalse(result['refreshed'])
        self.assertNotIn('fictional', json.dumps(result))
        self.assertEqual(list(self.ledger.db.iterdump()), before)

    def test_timeout_status_content_type_and_response_url_failures_retain_cache(self):
        self.cache.refresh()
        self.refused(error=socket.timeout('fictional timeout'))
        bad_status = Response(b'{}')
        bad_status.status = 500
        self.refused(bad_status)
        html = Response(json.dumps(public_payload()).encode())
        html.headers = {'Content-Type': 'text/html'}
        self.refused(html)
        moved = Response(json.dumps(public_payload()).encode())
        moved.geturl = lambda: 'https://example.invalid/fictional'
        self.refused(moved)
        self.refused(Response(b'not json'))
        self.refused(Response(b'[]'))
        self.assertTrue(self.cache.status()['available'])

    def test_unlisted_series_do_not_enter_the_cache(self):
        payload = public_payload()
        for observed in payload['observations']:
            observed['FXCHFCAD'] = {'v': '1.40'}
        self.rates_body = json.dumps(payload).encode()
        self.assertTrue(self.cache.refresh()['refreshed'])
        series = {row[0] for row in self.ledger.db.execute('SELECT DISTINCT series FROM fx_rate_observations')}
        self.assertEqual(series, set(SERIES))

    def test_status_reports_cache_provenance_and_empty_cache_is_unavailable(self):
        self.assertFalse(self.cache.status()['available'])
        self.assertFalse(self.cache.status()['holidays_available'])
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-06')['status'], 'unavailable')
        self.assertEqual(self.cache.lookup('CAD', 'CAD', '2017-01-06')['status'], 'available')
        self.cache.refresh()
        status = self.cache.status()
        self.assertEqual((status['first_date'], status['last_date']), ('2017-01-03', '2017-01-06'))
        self.assertEqual(status['observation_count'], 16)
        self.assertEqual(status['retrieved_at'], '2017-01-09T18:00:00+00:00')
        self.assertEqual((status['holidays_available'], status['holiday_first_date'], status['holiday_last_date'],
                          status['holidays_retrieved_at'], status['holiday_error']),
                         (True, '2017-01-02', '2017-01-02', '2017-01-09T18:00:00+00:00', None))
        row = self.ledger.db.execute('SELECT * FROM fx_rate_observations LIMIT 1').fetchone()
        self.assertEqual((row['base_currency'], row['quote_currency']), ('USD', 'CAD'))

    def test_unscheduled_closure_falls_back_and_a_single_missing_series_is_unavailable(self):
        payload = public_payload(date(2017, 1, 10), skip=('2017-01-05',))
        del payload['observations'][-1]['FXEURCAD']
        self.rates_body = json.dumps(payload).encode()
        self.provider.clock = lambda: date(2017, 1, 11)
        self.assertTrue(self.cache.refresh()['refreshed'])
        closure = self.cache.lookup('USD', 'CAD', '2017-01-05')
        self.assertEqual((closure['status'], closure['rate_date'], closure['used_preceding_business_day']),
                         ('available', '2017-01-04', True))
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-06')['rate_date'], '2017-01-06')
        partial = self.cache.lookup('EUR', 'CAD', '2017-01-10')
        self.assertEqual((partial['status'], partial['reason']), ('unavailable', 'missing_series'))
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-10')['status'], 'available')
        self.assertEqual(self.cache.lookup('USD', 'CAD', '2017-01-08')['rate_date'], '2017-01-06')
        status = self.cache.status()
        self.assertEqual(status['last_date'], '2017-01-10')
        self.assertNotIn('missing_publication_days', status)
