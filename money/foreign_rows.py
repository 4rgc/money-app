"""Rows of foreign-currency accounts become ordinary transactions counted in CAD at their day's rate."""
import json
import sqlite3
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


def revalue(ledger):
    """Fill in rows stored before their day's rate was published, in place; returns how many.

    No transaction id changes. Choices the owner already made on a row stay."""
    rates = ExchangeRates(ledger.db)
    rows = ledger.db.execute('''SELECT t.id,t.kind,s.currency,s.precision,s.amount_minor,s.source_date
        FROM transactions t JOIN currency_sources s ON s.transaction_id=t.id
        WHERE t.cad_basis='unavailable' ''').fetchall()
    changed = 0
    with ledger.db:
        for row in rows:
            value = cad_value(rates, row['currency'], row['precision'], row['amount_minor'], row['source_date'])
            if value is None:
                continue
            kind = ('expense' if value[0] < 0 else 'income') if row['kind'] == 'unreviewed' else row['kind']
            ledger.db.execute('''UPDATE transactions SET amount_cents=?,kind=?,cad_basis='converted',
                cad_rate_date=?,review_version=review_version+1 WHERE id=?''',
                (value[0], kind, value[1], row['id']))
            changed += 1
    return changed


def migrate(db):
    """Schema 16: keep the original amount and currency on transactions, and give rows saved by the
    earlier native import a transaction. Runs in the migration transaction; the raw source is not changed."""
    columns = {row[1] for row in db.execute('PRAGMA table_info(transactions)')}
    for name, declaration in (
        ('original_currency', 'TEXT'),
        ('original_amount_minor', 'INTEGER'),
        ('cad_basis', "TEXT CHECK(cad_basis IN ('converted','unavailable'))"),
        ('cad_rate_date', 'TEXT'),
    ):
        if name not in columns:
            db.execute(f'ALTER TABLE transactions ADD COLUMN {name} {declaration}')
    factory, db.row_factory = db.row_factory, sqlite3.Row
    try:
        rates = ExchangeRates(db)
        batches = db.execute('''SELECT DISTINCT i.id,i.source,i.mapping FROM imports i
            JOIN currency_sources s ON s.import_id=i.id JOIN accounts a ON a.id=s.account_id
            WHERE s.transaction_id IS NULL AND s.currency!='CAD' AND a.account_type='regular' ''').fetchall()
        for batch in batches:
            try:
                column = json.loads(batch['mapping'])['description']
                headers, records = read_statement(batch['source'].removeprefix('\ufeff'), {column})
                descriptions = {line: dict(zip(headers, values))[column].strip() for line, values in records}
            except (ValueError, KeyError, TypeError):
                continue
            for row in db.execute('''SELECT s.*,a.name FROM currency_sources s JOIN accounts a ON a.id=s.account_id
                    WHERE s.import_id=? AND s.transaction_id IS NULL ORDER BY s.source_row''', (batch['id'],)).fetchall():
                if row['source_row'] not in descriptions:
                    continue
                value = cad_value(rates, row['currency'], row['precision'], row['amount_minor'], row['source_date'])
                cents = value[0] if value else 0
                transaction = db.execute('''INSERT INTO transactions(import_id,source_row,account,date,description,
                    amount_cents,kind,account_id,original_currency,original_amount_minor,cad_basis,cad_rate_date)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',
                    (batch['id'], row['source_row'], row['name'], row['source_date'], descriptions[row['source_row']],
                     cents, 'expense' if cents < 0 else 'income' if cents > 0 else 'unreviewed', row['account_id'],
                     row['currency'], row['amount_minor'], 'converted' if value else 'unavailable',
                     value[1] if value else None)).lastrowid
                db.execute('UPDATE currency_sources SET transaction_id=?,revision=revision+1 WHERE id=?',
                           (transaction, row['id']))
    finally:
        db.row_factory = factory
