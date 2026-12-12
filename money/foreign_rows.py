"""Rows of foreign-currency accounts become ordinary transactions counted in CAD at their day's rate."""
import json
from fractions import Fraction

from money import accounts, transfers
from money.conversion_rules import _round
from money.exchange_rates import ExchangeRates
from money.tabular import read_statement


def cad_value(rates, currency, precision, amount_minor, day):
    """Signed CAD cents at the Bank of Canada rate of the day, with the rate date; None when unpublished."""
    rate = rates.lookup(currency, 'CAD', day)
    if rate['status'] != 'available':
        return None
    value = (Fraction(abs(amount_minor), 10 ** precision) * 100
             * Fraction(int(rate['rate_numerator']), int(rate['rate_denominator'])))
    cents = _round(value, 'half_up')
    return (-cents if amount_minor < 0 else cents), rate['rate_date']


def attach(ledger, import_id, destination, rows, mapping):
    """Store rows of already saved currency sources as transactions and link each source to its row.

    Runs inside the caller's transaction. A row whose rate is unpublished is stored with 0 cents and
    marked unavailable until revalue fills it in."""
    rates = ExchangeRates(ledger.db)
    prepared, values = [], {}
    for row in rows:
        value = cad_value(rates, row['currency'], row['precision'], row['amount_minor'], row['date'])
        values[row['source_row']] = value
        prepared.append(dict(row, account=destination['name'], amount_cents=value[0] if value else 0))
    transfer_ids, paypal_ids = ledger._store_statement_rows(
        {'rows': prepared, 'mapping': mapping}, range(len(prepared)), import_id, destination)
    for row in prepared:
        value = values[row['source_row']]
        ledger.db.execute('''UPDATE transactions SET original_currency=?,original_amount_minor=?,
            cad_basis=?,cad_rate_date=? WHERE import_id=? AND source_row=?''',
            (row['currency'], row['amount_minor'], 'converted' if value else 'unavailable',
             value[1] if value else None, import_id, row['source_row']))
        ledger.db.execute('''UPDATE currency_sources SET revision=revision+1,
            transaction_id=(SELECT id FROM transactions WHERE import_id=? AND source_row=?)
            WHERE import_id=? AND source_row=?''', (import_id, row['source_row']) * 2)
    if transfer_ids:
        transfers.reconcile(ledger.db, transfer_ids)
    if paypal_ids:
        ledger._reconcile_paypal_funding()


def _referenced(db, transaction_id):
    return db.execute('''SELECT 1 FROM paypal_events WHERE transaction_id=?1
        UNION ALL SELECT 1 FROM paypal_funding_matches WHERE transaction_id=?1
        UNION ALL SELECT 1 FROM transfer_pairs WHERE debit_transaction_id=?1 OR credit_transaction_id=?1
        UNION ALL SELECT 1 FROM reimbursement_allocations
            WHERE incoming_transaction_id=?1 OR expense_transaction_id=?1
        UNION ALL SELECT 1 FROM recurring_charges WHERE transaction_id=?1
        UNION ALL SELECT 1 FROM paypal_native_events WHERE cad_transaction_id=?1''',
        (transaction_id,)).fetchone() is not None


def revalue(ledger):
    """Fill in rows that were stored before their day's rate was published; returns how many.

    A row nobody has touched is stored again so merchant and type rules, and pairing, apply to its
    value; a row the owner has reviewed keeps its choices and only gets its amount."""
    rates = ExchangeRates(ledger.db)
    rows = ledger.db.execute('''SELECT t.id,t.kind,t.category,t.review_version,s.currency,s.precision,
            s.amount_minor,s.source_date,
            EXISTS(SELECT 1 FROM classification_decisions d
                   WHERE d.transaction_id=t.id AND d.manual_override=1) manual
        FROM transactions t JOIN currency_sources s ON s.transaction_id=t.id
        WHERE t.cad_basis='unavailable' ''').fetchall()
    changed = 0
    with ledger.db:
        for row in rows:
            value = cad_value(rates, row['currency'], row['precision'], row['amount_minor'], row['source_date'])
            if value is None:
                continue
            changed += 1
            if row['kind'] == 'unreviewed' and row['category'] == 'Uncategorized' \
                    and row['review_version'] == 0 and not row['manual'] and not _referenced(ledger.db, row['id']):
                ledger.db.execute('UPDATE currency_sources SET transaction_id=NULL WHERE transaction_id=?', (row['id'],))
                ledger.db.execute('DELETE FROM transactions WHERE id=?', (row['id'],))
                continue
            kind = ('expense' if value[0] < 0 else 'income') if row['kind'] == 'unreviewed' else row['kind']
            ledger.db.execute('''UPDATE transactions SET amount_cents=?,kind=?,cad_basis='converted',
                cad_rate_date=?,review_version=review_version+1 WHERE id=?''',
                (value[0], kind, value[1], row['id']))
    backfill(ledger)
    return changed


def backfill(ledger):
    """Give saved foreign-currency sources without a transaction one, without changing their source."""
    imports = ledger.db.execute('''SELECT DISTINCT i.id,i.source,i.mapping,i.account_id
        FROM imports i JOIN currency_sources s ON s.import_id=i.id
        JOIN accounts a ON a.id=s.account_id
        WHERE s.transaction_id IS NULL AND s.currency!='CAD' AND a.account_type='regular' ''').fetchall()
    for batch in imports:
        mapping = json.loads(batch['mapping'])
        try:
            headers, records = read_statement(batch['source'].removeprefix('﻿'), {mapping['description']})
        except (ValueError, KeyError, TypeError):
            continue
        descriptions = {line: dict(zip(headers, values))[mapping['description']].strip()
                        for line, values in records}
        rows = [dict(source_row=row['source_row'], date=row['source_date'], currency=row['currency'],
                     precision=row['precision'], amount_minor=row['amount_minor'],
                     description=descriptions[row['source_row']])
                for row in ledger.db.execute('''SELECT * FROM currency_sources
                    WHERE import_id=? AND transaction_id IS NULL ORDER BY source_row''', (batch['id'],))
                if row['source_row'] in descriptions]
        if rows:
            with ledger.db:
                ledger.db.execute('BEGIN IMMEDIATE')
                attach(ledger, batch['id'], accounts.get(ledger.db, batch['account_id']), rows,
                       dict({'institution': ''}, **mapping))

