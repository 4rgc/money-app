import sys

from money.ledger import Ledger
from test_paypal_workflow import paypal_csv, pp_row

ledger = Ledger(sys.argv[1])
try:
    account = ledger.create_account('Fictional PayPal', 'a' * 32, 'paypal')['account']
    purchases = [('Fictional Pottery', '-18.40', '11/20/2026'), ('Fictional Pottery', '-26.15', '11/22/2026'),
                 ('Fictional Pottery', '-9.00', '11/24/2026'), ('Fictional Bookshop', '-61.20', '11/09/2026'),
                 ('Fictional Kiosk', '-4.75', '11/03/2026')]
    rows = [pp_row('Express Checkout Payment', 'Completed', 'CAD', amount, name=name, date=date,
                   transaction_id=f'fictional-sale-{index}') for index, (name, amount, date) in enumerate(purchases)]
    preview = ledger.preview(paypal_csv(rows), account_id=account['id'],
                             mapping={'adapter': 'paypal', 'date_format': '%m/%d/%Y'})
    ledger.commit(preview['token'], list(range(len(preview['groups']))))
    print(len(purchases))
finally:
    ledger.db.close()
