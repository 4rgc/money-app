import sys

from money.ledger import Ledger


ledger = Ledger(sys.argv[1])
try:
    db = ledger.db
    # 'gap' stops the published series a day early, so the last day has no rate yet.
    days = ('2017-01-03', '2017-01-04', '2017-01-05') if 'gap' in sys.argv[2:] else (
        '2017-01-03', '2017-01-04', '2017-01-05', '2017-01-06')
    # Each call publishes a new batch, like a refresh that found a changed public table.
    number = db.execute('SELECT count(*) FROM fx_rate_batches').fetchone()[0]
    batch = f'{number:02x}'.ljust(64, 'b')
    db.execute('''INSERT INTO fx_rate_batches(id,provider,retrieved_at,content_sha256)
        VALUES(?, 'bank-of-canada', '2017-01-09T00:00:00+00:00', ?)''', (batch, batch[::-1]))
    for day in days:
        for series, currency, rate in (('FXUSDCAD', 'USD', '1.36'), ('FXJPYCAD', 'JPY', '0.0091')):
            db.execute('''INSERT INTO fx_rate_observations
                (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                VALUES(?,?,?, 'CAD',?,?)''', (batch, series, currency, day, rate))
    db.commit()
finally:
    ledger.db.close()
