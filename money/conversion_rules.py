"""Revisioned account conversion rules and exact expected-charge calculation.

An expectation is a prediction used only for matching. Actual cost comes from
the matched posted charge or explicit PayPal conversion evidence.
"""
import re
from datetime import date
from decimal import Decimal, localcontext
from fractions import Fraction

from money import accounts
from money.exchange_rates import ExchangeRates
from money.planning import Conflict, Planning, integer, operation_id, read_snapshot


CURRENCIES = ('CAD', 'USD', 'EUR', 'JPY', 'GBP')
PRECISION = {'CAD': 2, 'USD': 2, 'EUR': 2, 'GBP': 2, 'JPY': 0}
ROUNDINGS = ('half_up', 'half_even', 'down')
RATE_SOURCE = 'bank-of-canada'
RATE_DIRECTION = 'purchase_to_billing'
RATE_DATE_POLICY = 'purchase_date_preceding_business_day'
FEE_DENOMINATOR = 1_000_000
MAX_FEE_PERCENT = Decimal(100)
MAX_MINOR = 2**53 - 1
SAVE_FIELDS = {'account_id', 'rule_id', 'expected_revision', 'operation_id', 'effective_from',
               'effective_to', 'billing_currency', 'fee_percent', 'rounding', 'enabled'}
OPTIONAL_SAVE_FIELDS = {'rate_source', 'rate_direction', 'rate_date_policy'}


def _day(value, name):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError(f'{name} must be YYYY-MM-DD.')
    date.fromisoformat(value)
    return value


def _percent_to_numerator(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{1,3}(?:\.[0-9]{1,4})?', value):
        raise ValueError('Fee percent must be decimal text with at most four decimal places.')
    percent = Decimal(value)
    if percent > MAX_FEE_PERCENT:
        raise ValueError('Fee percent must be from 0 to 100.')
    return int(percent * 10_000)


def _decimal(fraction, places=40):
    with localcontext() as context:
        context.prec = places
        return format(Decimal(fraction.numerator) / Decimal(fraction.denominator), 'f')


def _rule(row):
    fee = Fraction(row['fee_numerator'], row['fee_denominator'])
    return {
        'rule_id': row['rule_id'], 'revision': row['revision'],
        'effective_from': row['effective_from'], 'effective_to': row['effective_to'],
        'billing_currency': row['billing_currency'], 'rate_source': row['provider'],
        'rate_direction': RATE_DIRECTION, 'rate_date_policy': row['rate_date_policy'],
        'fee_percent': _decimal(fee * 100), 'fee_numerator': row['fee_numerator'],
        'fee_denominator': row['fee_denominator'], 'fee_multiplier': _decimal(1 + fee),
        'rounding': row['rounding'], 'enabled': bool(row['enabled']),
        'created_at': row['created_at'],
    }


def _versions(db, account_id, latest_only=True):
    clause = '''AND v.revision=(SELECT max(revision) FROM account_fx_rule_versions
        WHERE rule_id=v.rule_id)''' if latest_only else ''
    return [_rule(row) for row in db.execute(f'''SELECT v.* FROM account_fx_rule_versions v
        JOIN account_fx_rules r ON r.id=v.rule_id WHERE r.account_id=? {clause}
        ORDER BY v.effective_from,v.rule_id,v.revision''', (account_id,))]


def read_rules(db, account_id, *, include_history=False):
    with read_snapshot(db):
        account = accounts.get(db, account_id)
        return {
            'account_id': account['id'], 'account_name': account['name'],
            'rules': _versions(db, account['id']),
            'history': _versions(db, account['id'], False) if include_history else None,
            'supported_currencies': list(CURRENCIES), 'supported_roundings': list(ROUNDINGS),
            'rate_source': RATE_SOURCE, 'rate_direction': RATE_DIRECTION,
            'rate_date_policy': RATE_DATE_POLICY,
        }


def _overlaps(first, second):
    return (first['effective_from'] <= (second['effective_to'] or '9999-12-31')
            and second['effective_from'] <= (first['effective_to'] or '9999-12-31'))


def save_rule(ledger, **payload):
    db = ledger.db
    if not SAVE_FIELDS <= set(payload) or set(payload) - SAVE_FIELDS - OPTIONAL_SAVE_FIELDS:
        raise ValueError('Provide exactly the conversion rule save fields.')
    account_id = integer(payload['account_id'], 'Account ID', 1)
    rule_id = payload['rule_id']
    if rule_id is not None:
        integer(rule_id, 'Rule ID', 1)
    expected = integer(payload['expected_revision'], 'Expected revision')
    operation_id(payload['operation_id'])
    if (rule_id is None) != (expected == 0):
        raise ValueError('A new rule has no rule ID and expected revision 0; an edit needs both.')
    start = _day(payload['effective_from'], 'Effective from')
    end = payload['effective_to']
    if end is not None and _day(end, 'Effective to') < start:
        raise ValueError('Effective to cannot be before effective from.')
    currency = payload['billing_currency']
    if not isinstance(currency, str) or currency not in CURRENCIES:
        raise ValueError('Billing currency is unsupported.')
    for field, supported in (('rate_source', RATE_SOURCE), ('rate_direction', RATE_DIRECTION),
                             ('rate_date_policy', RATE_DATE_POLICY)):
        if payload.get(field, supported) != supported:
            raise ValueError(f'Unsupported {field.replace("_", " ")}.')
    numerator = _percent_to_numerator(payload['fee_percent'])
    rounding = payload['rounding']
    if not isinstance(rounding, str) or rounding not in ROUNDINGS:
        raise ValueError('Rounding must be half_up, half_even or down.')
    if type(payload['enabled']) is not bool:
        raise ValueError('Enabled must be true or false.')
    enabled = payload['enabled']

    def save():
        account = accounts.get(db, account_id)
        if account['account_type'] == 'paypal':
            raise ValueError('Conversion rules belong to funding accounts, not the PayPal account.')
        if rule_id is None:
            db.execute('INSERT INTO account_fx_rules(account_id) VALUES(?)', (account_id,))
            target, revision = db.execute('SELECT last_insert_rowid()').fetchone()[0], 1
        else:
            row = db.execute('SELECT account_id FROM account_fx_rules WHERE id=?', (rule_id,)).fetchone()
            if row is None or row['account_id'] != account_id:
                raise ValueError('Rule does not belong to this account.')
            current = db.execute('SELECT max(revision) FROM account_fx_rule_versions WHERE rule_id=?',
                                 (rule_id,)).fetchone()[0]
            if current != expected:
                raise Conflict('Conversion rule changed. Load the saved rule before saving.')
            target, revision = rule_id, expected + 1
        candidate = {'effective_from': start, 'effective_to': end}
        if enabled and any(other['enabled'] and other['rule_id'] != target and _overlaps(candidate, other)
                           for other in _versions(db, account_id)):
            raise Conflict('Another enabled conversion rule covers these dates.')
        db.execute('''INSERT INTO account_fx_rule_versions
            (rule_id,revision,effective_from,effective_to,billing_currency,provider,rate_date_policy,
             fee_numerator,fee_denominator,rounding,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?)''',
            (target, revision, start, end, currency, RATE_SOURCE, RATE_DATE_POLICY,
             numerator, FEE_DENOMINATOR, rounding, int(enabled)))
        return next(rule for rule in _versions(db, account_id) if rule['rule_id'] == target)
    return Planning(ledger).mutate('conversion_rule', payload, save)


def _round(value, mode):
    quotient, remainder = divmod(value.numerator, value.denominator)
    twice = 2 * remainder
    if mode == 'half_up' and twice >= value.denominator:
        quotient += 1
    elif mode == 'half_even' and (twice > value.denominator
                                  or (twice == value.denominator and quotient % 2)):
        quotient += 1
    return quotient


def _result(account_id, **fields):
    base = {
        'status': 'unavailable', 'label': 'expected', 'reason': None, 'account_id': account_id,
        'expected_currency': None, 'expected_amount_minor': None, 'method': None,
        'rule_id': None, 'rule_revision': None, 'rate_observation_ids': [],
        'rate_requested_date': None, 'rate_date': None, 'used_preceding_business_day': False,
        'rate_numerator': None, 'rate_denominator': None, 'fee_multiplier': None,
        'fee_applied': False, 'rounding': None,
    }
    base.update(fields)
    return base


def expected_charge(db, account_id, purchase_date, currency, amount_minor, *, precision=None,
                    conversion_evidence=(), rates=None):
    """Return the expected charge in the account's billing currency, or why none exists.

    amount_minor is the signed native purchase amount. conversion_evidence is an
    iterable of {'currency', 'amount_minor'} PayPal conversion amounts.
    """
    accounts.get(db, account_id)
    _day(purchase_date, 'Purchase date')
    integer(amount_minor, 'Native amount', -MAX_MINOR)
    if amount_minor == 0:
        raise ValueError('Native amount must not be zero.')
    unavailable = lambda reason, **fields: _result(account_id, reason=reason, **fields)
    if not isinstance(currency, str) or currency not in CURRENCIES:
        return unavailable('unsupported_currency')
    if precision is not None and precision != PRECISION[currency]:
        return unavailable('unsupported_precision')
    evidence = set()
    for item in conversion_evidence:
        if (not isinstance(item, dict) or set(item) != {'currency', 'amount_minor'}
                or item['currency'] not in CURRENCIES or type(item['amount_minor']) is not int
                or item['amount_minor'] == 0 or abs(item['amount_minor']) > MAX_MINOR
                or (item['amount_minor'] < 0) != (amount_minor < 0)):
            raise ValueError('Conversion evidence needs a supported currency and a same-signed amount.')
        evidence.add((item['currency'], item['amount_minor']))
    with read_snapshot(db):
        matching = [rule for rule in _versions(db, account_id) if rule['enabled']
                    and rule['effective_from'] <= purchase_date
                    and purchase_date <= (rule['effective_to'] or '9999-12-31')]
        if not matching:
            return unavailable('no_rule')
        if len(matching) > 1:
            return unavailable('conflicting_rules')
        rule = matching[0]
        billing = rule['billing_currency']
        provenance = dict(expected_currency=billing, rule_id=rule['rule_id'],
                          rule_revision=rule['revision'], rounding=rule['rounding'],
                          rate_requested_date=purchase_date)
        if currency == billing:
            return _result(account_id, status='available', method='same_currency',
                           expected_amount_minor=amount_minor, **provenance)
        amounts = {minor for code, minor in evidence if code == billing}
        if len(amounts) > 1:
            return unavailable('conflicting_evidence', **provenance)
        if amounts:
            return _result(account_id, status='available', method='paypal_conversion',
                           expected_amount_minor=amounts.pop(), **provenance)
        rate = (rates or ExchangeRates(db)).lookup(currency, billing, purchase_date)
        if rate['status'] != 'available':
            return unavailable('rate_' + rate['reason'], **provenance)
        multiplier = 1 + Fraction(rule['fee_numerator'], rule['fee_denominator'])
        value = (Fraction(abs(amount_minor), 10 ** PRECISION[currency])
                 * Fraction(int(rate['rate_numerator']), int(rate['rate_denominator']))
                 * multiplier * 10 ** PRECISION[billing])
        magnitude = _round(value, rule['rounding'])
        provenance.update(
            rate_observation_ids=rate['observation_ids'], rate_date=rate['rate_date'],
            used_preceding_business_day=rate['used_preceding_business_day'],
            rate_numerator=rate['rate_numerator'], rate_denominator=rate['rate_denominator'],
            fee_multiplier=_decimal(multiplier), fee_applied=multiplier != 1)
        if magnitude == 0:
            return unavailable('rounds_to_zero', **provenance)
        if magnitude > MAX_MINOR:
            return unavailable('amount_out_of_range', **provenance)
        return _result(account_id, status='available', method='account_rule',
                       expected_amount_minor=-magnitude if amount_minor < 0 else magnitude, **provenance)
