"""Read-only inbox: questions derived from current ledger evidence, nothing stored (ADR 0016)."""
from money.ledger import group_evidence_rows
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


def _unreadable_questions(db):
    """One question per PayPal group the parser could not read.

    Funding ties and groups missing a CAD value are not unreadable (inbox spec); they wait for their own questions.
    """
    questions = []
    for group in db.execute('''SELECT g.id,g.date,coalesce(p.reason,g.reason) reason,a.name account,
            (SELECT count(DISTINCT e.source_row) FROM paypal_group_evidence e WHERE e.group_id=g.id) row_count
            FROM paypal_groups g JOIN accounts a ON a.id=g.account_id
            LEFT JOIN paypal_group_problems p ON p.group_id=g.id
            WHERE g.status='unresolved' AND g.problem_kind!='missing_cad_evidence'
            AND coalesce(p.reason,g.reason) NOT LIKE 'PayPal funding relationships%'
            ORDER BY g.date,g.id'''):
        rows = []
        for row in group_evidence_rows(db, group['id']):
            raw = dict(zip(row['headers'], row['values']))
            rows.append({'date': raw['Date'], 'type': raw['Type'], 'name': raw['Name'],
                         'amount': raw['Amount'], 'currency': raw['Currency'], 'status': raw['Status']})
        questions.append({
            'id': f"unreadable:{group['id']}", 'kind': 'unreadable',
            'title': "We couldn't read this PayPal activity", 'account': group['account'],
            'date': group['date'], 'reason': group['reason'], 'rows': rows,
            'settles_count': max(1, group['row_count']), 'settles_cents': 0})
    return questions


def inbox(db):
    """Open questions sorted by transactions settled, then CAD total, then oldest first."""
    with read_snapshot(db):
        questions = _category_questions(db) + _unreadable_questions(db)
    questions.sort(key=lambda q: (-q['settles_count'], -q['settles_cents'], q['date'], q['id']))
    return {'questions': questions, 'count': len(questions)}
