"""Conservative, versioned interpretation of PayPal activity CSV exports."""
from collections import defaultdict
from datetime import datetime
from decimal import Decimal, InvalidOperation
import re

from money.tabular import read_statement


HEADERS = (
    'Date', 'Time', 'TimeZone', 'Name', 'Type', 'Status', 'Currency',
    'Amount', 'Fees', 'Total', 'Exchange Rate', 'Receipt ID', 'Balance',
    'Transaction ID', 'Item Title',
)
VERSION = 'paypal-csv-v1'
INTERPRETATION_VERSION = 'paypal-evidence-roles-v5'
_PAYMENTS = {'PreApproved Payment Bill User Payment', 'Express Checkout Payment'}
_DEPOSITS = {'Bank Deposit to PP Account', 'General Card Deposit'}
_WITHDRAWALS = {'User Initiated Withdrawal', 'General Card Withdrawal'}
_PERSONAL_RECEIVED = {'General Payment', 'Payment Received'}
_CURRENCIES = {'CAD': 2, 'USD': 2, 'EUR': 2, 'JPY': 0, 'GBP': 2}


def _money(value, currency):
    try:
        text = value.strip()
        # No permissive comma removal or exponent syntax: malformed grouping
        # must not silently change the amount's meaning.
        if not re.fullmatch(
                r'[+-]?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?', text):
            raise ValueError
        amount = Decimal(text.replace(',', ''))
        if not amount.is_finite() or abs(amount) > Decimal('1000000000000'):
            raise ValueError
        scaled = amount * (10 ** _CURRENCIES[currency])
        if scaled != scaled.to_integral_value():
            raise ValueError
        return int(scaled)
    except (InvalidOperation, AttributeError, KeyError, ValueError, OverflowError):
        raise ValueError('Invalid PayPal amount or unsupported fractional currency unit.') from None


def parse(source, date_format='%m/%d/%Y'):
    if not isinstance(source, str) or len(source.encode('utf-8')) > 2_000_000:
        raise ValueError('Import must be UTF-8 CSV, at most 2 MB.')
    if date_format not in ('%m/%d/%Y', '%d/%m/%Y', '%Y-%m-%d'):
        raise ValueError('Select a supported PayPal date format.')
    source_text = source.removeprefix('\ufeff')
    first_line = source_text.splitlines()[0] if source_text.splitlines() else ''
    if first_line.count('\t') > first_line.count(','):
        raise ValueError('PayPal adapter requires a comma-separated CSV export.')
    try:
        fields, records = read_statement(source_text, set(HEADERS))
    except ValueError:
        raise ValueError('Unsupported PayPal headers or malformed CSV.') from None
    if len(fields) != len(HEADERS) or set(fields) != set(HEADERS):
        raise ValueError('Unsupported PayPal headers.')
    by_stamp, rows = defaultdict(list), []
    for source_row, values in records:
        raw = dict(zip(fields, values))
        try:
            day = datetime.strptime(raw['Date'].strip(), date_format).date().isoformat()
            time_text = raw['Time'].strip()
            datetime.strptime(time_text, '%H:%M:%S')
            currency = raw['Currency'].strip()
            if currency not in _CURRENCIES or not raw['TimeZone'].strip():
                raise ValueError
            amount = _money(raw['Amount'], currency)
            total = _money(raw['Total'], currency)
            fee = _money(raw['Fees'], currency)
        except (ValueError, InvalidOperation):
            raise ValueError(f'Row {source_row}: invalid PayPal date, time, currency or amount.') from None
        row = dict(source_row=source_row, cells=raw, date=day, currency=currency,
                   amount_minor=amount, total_minor=total, fee_minor=fee)
        rows.append(row)
        by_stamp[(day, time_text, raw['TimeZone'].strip())].append(row)

    # Distinct IDs can repeat across lifecycle states. Preserve source rows and
    # use IDs only as supporting relationship evidence, never as occurrence keys.
    groups = []
    for stamp, members in by_stamp.items():
        group = interpret_group(stamp, members, lifecycle_rows=rows)
        group['source_rows'] = [r['source_row'] for r in members]
        group['rows'] = [{'source_row': r['source_row'], 'headers': fields,
                          'values': [r['cells'][h] for h in fields]} for r in members]
        groups.append(group)
    return {'version': VERSION, 'interpretation_version': INTERPRETATION_VERSION,
            'rows': rows, 'groups': groups}


def _unresolved(stamp, rows, reason, problem_kind='unsupported_lifecycle'):
    return dict(status='unresolved', kind='unresolved', date=stamp[0],
                time=stamp[1], timezone=stamp[2], description='', amount_cents=None,
                reason=reason, problem_kind=problem_kind, events=[],
                evidence=[r['source_row'] for r in rows])


def _received_personal_payment(stamp, rows):
    """A lone completed, named, incoming personal payment awaits "What was this money?"."""
    if len(rows) != 1:
        return None
    row = rows[0]
    if (row['cells']['Type'].strip() not in _PERSONAL_RECEIVED
            or row['cells']['Status'].strip() != 'Completed'
            or row['amount_minor'] <= 0 or not row['cells']['Name'].strip()):
        return None
    group = _unresolved(stamp, rows, 'Personal payment received through PayPal.',
                        'personal_payment_received')
    group.update(description=row['cells']['Name'].strip(),
                 amount_cents=row['amount_minor'] if row['currency'] == 'CAD' else None)
    return group


def _evidence_role(row):
    kind = row['cells']['Type'].strip()
    if kind in _PAYMENTS:
        return 'purchase'
    if kind in _DEPOSITS:
        return 'deposit'
    if kind in _WITHDRAWALS:
        return 'withdrawal'
    return {
        'Payment Refund': 'refund',
        'General Currency Conversion': 'conversion',
        'General Authorization': 'authorization',
        'Void of Authorization': 'void',
        'Other': 'other',
        'Reversal of ACH Withdrawal Transaction': 'withdrawal_reversal',
        'Reversal of ACH Deposit': 'deposit_reversal',
    }.get(kind, 'unknown')


def _merchant_event(row, role, conversions):
    direction = -1 if role == 'purchase' else 1
    if row['amount_minor'] * direction <= 0 or not row['cells']['Name'].strip():
        return None, 'Completed merchant event has unsupported amount or missing merchant.', 'conflicting_relationships'
    evidence = [row['source_row']]
    amount = row['amount_minor']
    if row['currency'] != 'CAD':
        if role == 'purchase' and not conversions:
            return dict(kind=role, amount_cents=None,
                        currency=row['currency'], precision=_CURRENCIES[row['currency']],
                        amount_minor=amount, description=row['cells']['Name'].strip(),
                        date=row['date'], evidence=evidence), None, None
        foreign = [item for item in conversions if item['currency'] == row['currency']
                   and item['amount_minor'] == -amount
                   and item['cells']['Status'].strip() == 'Completed']
        cad = [item for item in conversions if item['currency'] == 'CAD'
               and item['amount_minor'] * direction > 0
               and item['cells']['Status'].strip() == 'Completed']
        if len(foreign) != 1 or len(cad) != 1:
            conflicting = (len(foreign) > 1 or len(cad) > 1
                or any(item['currency'] == row['currency'] and item not in foreign for item in conversions)
                or any(item['currency'] == 'CAD' and item not in cad for item in conversions))
            return (None, f'Foreign {role} has conflicting conversion relationships.' if conflicting
                    else f'Foreign {role} is missing authoritative CAD conversion evidence.',
                    'conflicting_relationships' if conflicting else 'missing_cad_evidence')
        amount = cad[0]['amount_minor']
        evidence.extend((foreign[0]['source_row'], cad[0]['source_row']))
    event = dict(kind=role, amount_cents=amount,
                 description=row['cells']['Name'].strip(), date=row['date'],
                 evidence=evidence)
    if row['currency'] != 'CAD':
        event.update(currency=row['currency'], precision=_CURRENCIES[row['currency']],
                     amount_minor=row['amount_minor'])
    return event, None, None


def _authorization_agrees(authorization, purchase, merchant, *, allow_amount_change=False):
    currency_amount_agree = (
        authorization['currency'] == purchase['currency']
        and authorization['amount_minor'] == purchase['amount_minor']
        or authorization['currency'] == 'CAD'
        and authorization['amount_minor'] == merchant['amount_cents'])
    funded_final_amount = (
        allow_amount_change
        and authorization['cells']['Status'].strip() == 'Completed'
        and authorization['currency'] == purchase['currency'] == 'CAD'
        and bool(authorization['cells']['Name'].strip()))
    return ((currency_amount_agree or funded_final_amount) and authorization['amount_minor'] < 0
            and (not authorization['cells']['Name'].strip()
                 or authorization['cells']['Name'].strip().casefold()
                 == purchase['cells']['Name'].strip().casefold()))


def interpret_group(stamp, rows, lifecycle_rows=None):
    """Resolve only if every row has a supported, arithmetically consistent role."""
    if any(r['fee_minor'] != 0 or r['total_minor'] != r['amount_minor'] + r['fee_minor']
           for r in rows):
        return _unresolved(stamp, rows, 'PayPal fee or total arithmetic is unsupported.')

    received = _received_personal_payment(stamp, rows)
    if received:
        return received

    roles = defaultdict(list)
    for row in rows:
        roles[_evidence_role(row)].append(row)
    payments = roles['purchase']
    completed_payments = [r for r in payments if r['cells']['Status'].strip() == 'Completed']
    refunds = roles['refund']
    completed_refunds = [r for r in refunds if r['cells']['Status'].strip() == 'Completed']
    conversions = roles['conversion']
    funding = roles['deposit'] + roles['withdrawal']
    lifecycle_rows = lifecycle_rows or rows
    events = []
    used = set()

    if len(funding) > 1:
        return _unresolved(stamp, rows, 'Multiple funding movements share this PayPal timestamp.', 'conflicting_relationships')
    if len(completed_payments) > 1 or len(completed_refunds) > 1:
        return _unresolved(stamp, rows, 'Multiple merchant events share this PayPal timestamp.', 'conflicting_relationships')
    if completed_payments and completed_refunds:
        return _unresolved(stamp, rows, 'Purchase and refund interpretations conflict.', 'conflicting_relationships')
    merchant_row = (completed_payments or completed_refunds or [None])[0]
    if merchant_row:
        event, problem, problem_kind = _merchant_event(merchant_row,
            'purchase' if completed_payments else 'refund', conversions)
        if problem:
            return _unresolved(stamp, rows, problem, problem_kind)
        events.append(event)
        used.update(event['evidence'])

    merchant = next((event for event in events if event['kind'] in ('purchase', 'refund')), None)
    for row in funding:
        typ, status = row['cells']['Type'].strip().rstrip(), row['cells']['Status'].strip()
        native_funding = (
            merchant is not None and merchant['kind'] == 'purchase'
            and merchant['amount_cents'] is None
            and row['currency'] == merchant['currency'])
        if ((row['currency'] != 'CAD' and not native_funding)
                or row['amount_minor'] == 0 or status not in ('Pending', 'Completed')):
            return _unresolved(stamp, rows, 'Funding movement has unsupported currency, amount or status.')
        if ((typ in _DEPOSITS and row['amount_minor'] < 0)
                or (typ in _WITHDRAWALS and row['amount_minor'] > 0)):
            return _unresolved(stamp, rows, 'Funding direction conflicts with its deposit or withdrawal role.', 'conflicting_relationships')
        settlement_eligible = status == 'Completed'
        expected_funding = (merchant['amount_minor'] if native_funding else
                            merchant['amount_cents'] if merchant else None)
        if (not settlement_eligible and typ in ('Bank Deposit to PP Account',
                                                  'General Card Deposit')
                and merchant and merchant['kind'] == 'purchase'
                and expected_funding is not None
                and row['amount_minor'] == -expected_funding):
            settlement_eligible = True
        event = dict(kind='funding',
                     amount_cents=row['amount_minor'] if row['currency'] == 'CAD' else None,
                     description=typ, date=row['date'], evidence=[row['source_row']],
                     settlement_eligible=settlement_eligible)
        if native_funding:
            event.update(currency=row['currency'], precision=_CURRENCIES[row['currency']],
                         amount_minor=row['amount_minor'])
        events.append(event)
        used.add(row['source_row'])

    # Conversion rows count only when attached to the corresponding foreign
    # merchant event; never silently discard an orphan or duplicate conversion.
    for row in conversions:
        if row['source_row'] not in used:
            return _unresolved(stamp, rows, 'Currency conversion is not uniquely linked to an event.', 'conflicting_relationships')

    merchant_funding_amount = (merchant.get('amount_minor') if merchant and
                               merchant['amount_cents'] is None
                               else merchant['amount_cents'] if merchant else None)
    if merchant and roles['deposit'] and any(
            row['amount_minor'] != -merchant_funding_amount
            or (merchant['amount_cents'] is None and row['currency'] != merchant['currency'])
            for row in roles['deposit']):
        return _unresolved(stamp, rows, 'Funding amount does not exactly match the merchant event.', 'conflicting_relationships')

    withdrawal_reversals = [r for r in rows if
                            r['cells']['Type'].strip() == 'Reversal of ACH Withdrawal Transaction'
                            and r['cells']['Status'].strip() == 'Denied']
    deposit_reversals = [r for r in rows if
                         r['cells']['Type'].strip() == 'Reversal of ACH Deposit'
                         and r['cells']['Status'].strip() == 'Completed']
    if withdrawal_reversals or deposit_reversals:
        if len(withdrawal_reversals) != 1 or len(deposit_reversals) != 1:
            return _unresolved(stamp, rows, 'ACH withdrawal denial lacks a unique reversal pair.')
        withdrawal, deposit = withdrawal_reversals[0], deposit_reversals[0]
        txid = withdrawal['cells']['Transaction ID'].strip()
        prior = [r for r in lifecycle_rows
                 if r['cells']['Type'].strip() == 'User Initiated Withdrawal'
                 and r['cells']['Status'].strip() == 'Pending'
                 and r['cells']['Transaction ID'].strip() == txid]
        if (not txid or len(prior) != 1 or withdrawal['currency'] != 'CAD'
                or deposit['currency'] != 'CAD'
                or withdrawal['amount_minor'] != -deposit['amount_minor']
                or abs(prior[0]['amount_minor']) != abs(withdrawal['amount_minor'])):
            return _unresolved(stamp, rows, 'ACH withdrawal denial reversal evidence conflicts.', 'conflicting_relationships')
        used.update((withdrawal['source_row'], deposit['source_row']))
        events.append(dict(kind='bookkeeping', amount_cents=None,
                           description='Denied ACH withdrawal reversal', date=stamp[0],
                           evidence=[withdrawal['source_row'], deposit['source_row']]))

    auth_voids = [r for r in rows if r['cells']['Type'].strip() == 'Void of Authorization'
                  and r['cells']['Status'].strip() == 'Reversed']
    other_rows = [r for r in rows if r['cells']['Type'].strip() == 'Other'
                  and r['cells']['Status'].strip() == 'Completed']
    if auth_voids or other_rows:
        if len(auth_voids) != 1 or len(other_rows) != 1:
            return _unresolved(stamp, rows, 'Other row lacks a unique matching authorization void.')
        void, other = auth_voids[0], other_rows[0]
        txid = void['cells']['Transaction ID'].strip()
        prior = [r for r in lifecycle_rows
                 if r['cells']['Type'].strip() == 'General Authorization'
                 and r['cells']['Status'].strip() == 'Pending'
                 and r['cells']['Transaction ID'].strip() == txid]
        if (not txid or len(prior) != 1 or void['currency'] != other['currency']
                or void['amount_minor'] == 0
                or abs(void['amount_minor']) != abs(other['amount_minor'])
                or void['cells']['Name'].strip() != other['cells']['Name'].strip()
                or any(abs(r['amount_minor']) != abs(void['amount_minor'])
                       or r['cells']['Name'].strip() != void['cells']['Name'].strip()
                       for r in prior)):
            return _unresolved(stamp, rows, 'Authorization void and Other evidence do not agree.', 'conflicting_relationships')
        used.update((void['source_row'], other['source_row']))
        events.append(dict(kind='bookkeeping', amount_cents=None,
                           description='Voided authorization lifecycle', date=stamp[0],
                           evidence=[void['source_row'], other['source_row']]))

    allow_authorization_amount_change = (
        len(roles['authorization']) == 1
        and len(roles['deposit']) == 1
        and merchant is not None and merchant['kind'] == 'purchase'
        and merchant['amount_cents'] is not None
        and any(event['kind'] == 'funding'
                and event['settlement_eligible']
                and event['amount_cents'] == -merchant['amount_cents']
                for event in events))
    for row in roles['authorization']:
        status = row['cells']['Status'].strip()
        if status not in ('Pending', 'Completed') or row['amount_minor'] >= 0:
            return _unresolved(stamp, rows, 'Authorization has unsupported status or direction.')
        if merchant_row:
            if merchant['amount_cents'] is None and row['currency'] == 'CAD':
                return _unresolved(stamp, rows,
                    'CAD authorization does not establish the foreign purchase conversion.',
                    'missing_cad_evidence')
            if not completed_payments or not _authorization_agrees(
                    row, merchant_row, merchant,
                    allow_amount_change=allow_authorization_amount_change):
                return _unresolved(stamp, rows, 'Authorization conflicts with the merchant purchase evidence.', 'conflicting_relationships')
        elif any(event['kind'] != 'bookkeeping' for event in events):
            return _unresolved(stamp, rows, 'Authorization lacks a unique compatible merchant relationship.')
        events.append(dict(kind='bookkeeping', amount_cents=None,
                           description='General Authorization', date=row['date'],
                           evidence=[row['source_row']]))
        used.add(row['source_row'])

    for row in rows:
        if row['source_row'] in used:
            continue
        typ, status = row['cells']['Type'].strip(), row['cells']['Status'].strip()
        return _unresolved(stamp, rows,
                           'Unsupported PayPal lifecycle or unaccounted source row: '
                           f'{typ}/{status}.')
    if len(used) != len(rows):
        return _unresolved(stamp, rows, 'Not all PayPal source rows have a supported interpretation.')
    if not events:
        return _unresolved(stamp, rows, 'Timestamp group does not establish an economic event.')

    primary = next((e for e in events if e['kind'] in ('purchase', 'refund')),
                   next((e for e in events if e['kind'] == 'funding'), events[0]))
    kind = primary['kind']
    group = dict(status='resolved', kind=kind, date=stamp[0], time=stamp[1],
                 timezone=stamp[2], description=primary.get('description', ''),
                 amount_cents=primary.get('amount_cents'), reason=None, events=events,
                 problem_kind=None, evidence=[r['source_row'] for r in rows])
    if primary.get('currency') and primary['kind'] == 'purchase':
        group.update(native_currency=primary['currency'],
                     native_amount_minor=primary['amount_minor'],
                     native_precision=primary['precision'],
                     valuation_status='missing_cad' if primary['amount_cents'] is None else 'actual_cad')
    return group
