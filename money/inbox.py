"""Read-only inbox: questions derived from current ledger evidence, nothing stored (ADR 0016)."""
from money.planning import read_snapshot


def _category_questions(db):
    """One question per description for PayPal purchases still waiting for a category."""
    groups = {}
    for row in db.execute('''SELECT t.id,t.date,t.account,t.description,t.details,t.amount_cents
            FROM paypal_events e
            JOIN transactions t ON t.id=e.transaction_id
            JOIN classification_decisions d ON d.transaction_id=t.id
            WHERE e.kind='purchase' AND t.category='Uncategorized' AND d.manual_override=0
            ORDER BY t.date,t.id'''):
        groups.setdefault((row['account'], row['description']), []).append(row)
    questions = []
    for (account, description), rows in groups.items():
        first = rows[0]
        count = len(rows)
        questions.append({
            'id': f'category:{account}:{description}', 'kind': 'category',
            'title': f'What category is {description}?',
            'account': account, 'date': first['date'],
            'amount_cents': first['amount_cents'], 'description': description,
            'details': first['details'],
            'evidence': ('No confirmed rule matches this PayPal purchase.' if count == 1 else
                         f'No confirmed rule matches these {count} PayPal purchases.'),
            'settles_count': count,
            'settles_cents': sum(abs(row['amount_cents']) for row in rows),
            'transaction_ids': [row['id'] for row in rows]})
    return questions


def inbox(db):
    """Open questions sorted by transactions settled, then CAD total, then oldest first."""
    with read_snapshot(db):
        questions = _category_questions(db)
    questions.sort(key=lambda q: (-q['settles_count'], -q['settles_cents'], q['date'], q['id']))
    return {'questions': questions, 'count': len(questions)}
