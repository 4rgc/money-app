"""Revision-checked, receipted edits to declared coverage and account closure (ADR 0010)."""
import json
import re
from datetime import date, timedelta

from money import accounts
from money.accounts import AccountConflict

MAX_RECEIPTS = 1000


class CoverageConflict(AccountConflict):
    """The edit was prepared against an older revision, or its operation ID was reused."""


def _day(value, label):
    try:
        if isinstance(value, str) and re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
            return date.fromisoformat(value).isoformat()
    except ValueError:
        pass
    raise ValueError(f'{label} must be a real date as YYYY-MM-DD.')


def _revision(value):
    if type(value) is not int or not 0 <= value <= 2**53 - 1:
        raise ValueError('Expected revision must be a non-negative integer.')
    return value


def _receipted(db, operation_id, kind, payload, apply):
    accounts.validate_operation_id(operation_id)
    digest = json.dumps(payload, sort_keys=True)
    with db:
        db.execute('BEGIN IMMEDIATE')
        old = db.execute('SELECT kind,payload,result FROM coverage_receipts WHERE operation_id=?',
                         (operation_id,)).fetchone()
        if old:
            if old['kind'] != kind or old['payload'] != digest:
                raise CoverageConflict('Operation ID was already used for a different request.')
            return json.loads(old['result'])
        result = apply()
        db.execute('INSERT INTO coverage_receipts(operation_id,kind,payload,result) VALUES(?,?,?,?)',
                   (operation_id, kind, digest, json.dumps(result)))
        db.execute('''DELETE FROM coverage_receipts WHERE sequence NOT IN (
            SELECT sequence FROM coverage_receipts ORDER BY sequence DESC LIMIT ?)''', (MAX_RECEIPTS,))
        return result


def receipt(db, operation_id):
    accounts.validate_operation_id(operation_id)
    row = db.execute('SELECT result FROM coverage_receipts WHERE operation_id=?', (operation_id,)).fetchone()
    return {'operation_id': operation_id, 'result': json.loads(row[0]) if row else None}


def edit_range(db, import_id, covers, expected_revision, operation_id):
    """Change one import's declared range; raw rows and source text are untouched."""
    if not isinstance(covers, dict) or set(covers) != {'from', 'to'}:
        raise ValueError('Covered range needs a from and a to date.')
    first, last = _day(covers['from'], 'From date'), _day(covers['to'], 'To date')
    if first > last:
        raise ValueError('Covered range must start on or before its end.')
    expected = _revision(expected_revision)

    def apply():
        row = db.execute('SELECT revision FROM import_ranges WHERE import_id=?', (import_id,)).fetchone()
        if row is None or row['revision'] != expected:
            raise CoverageConflict('This range changed since you loaded it. Reload and try again.')
        db.execute('''UPDATE import_ranges SET covered_from=?,covered_to=?,inferred=0,revision=revision+1
            WHERE import_id=?''', (first, last, import_id))
        return {'import_id': import_id, 'covered_from': first, 'covered_to': last,
                'inferred': False, 'revision': expected + 1}

    return _receipted(db, operation_id, 'range', [import_id, first, last, expected], apply)


def close_account(db, account_id, closed_on, expected_revision, operation_id):
    """Record the stop date after which an account counts toward no month's completeness."""
    account = accounts.get(db, account_id)
    stop = _day(closed_on, 'Stop date')
    expected = _revision(expected_revision)

    def apply():
        row = db.execute('SELECT revision FROM account_closures WHERE account_id=?',
                         (account['id'],)).fetchone()
        if (row['revision'] if row else 0) != expected:
            raise CoverageConflict('This account changed since you loaded it. Reload and try again.')
        db.execute('''INSERT INTO account_closures(account_id,closed_on,revision) VALUES(?,?,1)
            ON CONFLICT(account_id) DO UPDATE SET closed_on=excluded.closed_on,revision=revision+1''',
                   (account['id'], stop))
        return {'account_id': account['id'], 'closed_on': stop, 'revision': expected + 1}

    return _receipted(db, operation_id, 'close', [account['id'], stop, expected], apply)


def closures(db):
    return [dict(row) for row in db.execute('''SELECT c.account_id, a.name AS account, c.closed_on,
        c.revision FROM account_closures c JOIN accounts a ON a.id=c.account_id ORDER BY a.name''')]


def _next_day(day):
    return (date.fromisoformat(day) + timedelta(days=1)).isoformat()


def timeline(db, today):
    """Per account: declared ranges, close date and the holes between them and after the last one.

    The tail runs to today, or to the close date when that comes first. Days before an account's
    first range are not holes: nothing says the account existed then."""
    closed = {row['account_id']: row['closed_on']
              for row in db.execute('SELECT account_id, closed_on FROM account_closures')}
    grouped = {}
    for row in db.execute('''SELECT i.account_id, i.account, r.import_id, r.covered_from, r.covered_to,
            r.inferred FROM import_ranges r JOIN imports i ON i.id=r.import_id
            ORDER BY i.account, r.covered_from, r.covered_to, r.import_id'''):
        grouped.setdefault((row['account_id'], row['account']), []).append(row)
    result = []
    for (account_id, name), rows in grouped.items():
        end = min(today.isoformat(), closed.get(account_id, '9999-12-31'))
        holes, reached = [], None
        for row in rows:
            if reached is not None and row['covered_from'] > reached:
                holes.append({'from': reached,
                              'to': (date.fromisoformat(row['covered_from']) - timedelta(days=1)).isoformat()})
            after = _next_day(row['covered_to'])
            reached = after if reached is None or after > reached else reached
        if reached <= end:
            holes.append({'from': reached, 'to': end})
        result.append({'account_id': account_id, 'account': name, 'closed_on': closed.get(account_id),
                       'ranges': [{'import_id': r['import_id'], 'from': r['covered_from'],
                                   'to': r['covered_to'], 'inferred': bool(r['inferred'])} for r in rows],
                       'holes': holes})
    return result
