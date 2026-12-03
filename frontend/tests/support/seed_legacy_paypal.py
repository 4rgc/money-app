import sys

from money.ledger import Ledger
from test_paypal_reprocessing import import_legacy_group
from test_paypal_workflow import pp_row


ledger = Ledger(sys.argv[1])
try:
    account = ledger.create_account('Fictional legacy PayPal', 'a' * 32, 'paypal')['account']
    currency = 'USD' if len(sys.argv) > 2 and sys.argv[2] == 'missing-cad' else 'CAD'
    identifier = import_legacy_group(ledger, account, [
        pp_row('Express Checkout Payment', 'Completed', currency, '-13.17',
               name='Fictional Hazel goods', transaction_id='fictional-hazel-sale'),
        pp_row('General Authorization', 'Completed', currency, '-13.17',
               name='Fictional Hazel goods', transaction_id='fictional-hazel-authorization'),
    ])
    print(identifier)
finally:
    ledger.db.close()
