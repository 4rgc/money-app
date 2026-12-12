"""One refresh for every automatic match (ADR 0020).

Funding matches, transfer pairs and currency matches are a rebuildable cache of the
imported rows and the owner's answers. Every import, answer, undo and reprocess ends
here, so the result never depends on the order things arrived in.
"""
from money import transfers


def refresh(db, *, currency=True, rates=None, operation_id=None, group_ids=None):
    """Run funding matching, transfer pairing and currency matching, in that order."""
    from money.ledger import Ledger
    Ledger.reconcile_paypal_funding(db)
    waiting = [row[0] for row in db.execute('''SELECT t.id FROM transactions t
        WHERE t.transfer_intent=1 AND t.kind='expense' AND NOT EXISTS (
            SELECT 1 FROM transfer_pairs p
            WHERE p.debit_transaction_id=t.id OR p.credit_transaction_id=t.id)''')]
    if waiting:
        transfers.reconcile(db, waiting)
    if not currency:
        return []
    from money.currency_matching import run_automatic
    return run_automatic(db, operation_id=operation_id, group_ids=group_ids, rates=rates)
