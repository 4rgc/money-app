"""Append-only journal of owner answers, with once-only baselines (ADR 0020).

Nothing writes here yet; later tickets project answers through it.
"""
import json
import sqlite3


SUBJECT_PREFIXES = ('transaction:', 'paypal_group:')


def migrate(db):
    db.execute('''CREATE TABLE IF NOT EXISTS answer_journal (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK(length(kind)>0),
        subject TEXT NOT NULL CHECK(subject GLOB 'transaction:[0-9]*' OR subject GLOB 'paypal_group:?*'),
        value TEXT NOT NULL CHECK(json_valid(value)),
        touched TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(touched) AND json_type(touched)='array'),
        operation_id TEXT NOT NULL REFERENCES planning_receipts(operation_id),
        undoes_id INTEGER UNIQUE REFERENCES answer_journal(id),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK((kind='undo')=(undoes_id IS NOT NULL)))''')
    db.execute('CREATE INDEX IF NOT EXISTS answer_journal_subject ON answer_journal(subject,id)')
    db.execute('''CREATE TABLE IF NOT EXISTS answer_baselines (
        table_name TEXT NOT NULL CHECK(length(table_name)>0),
        row_id INTEGER NOT NULL,
        fields TEXT NOT NULL CHECK(json_valid(fields) AND json_type(fields)='object'),
        first_answer_id INTEGER NOT NULL REFERENCES answer_journal(id),
        PRIMARY KEY(table_name,row_id))''')
    # An undo names an ordinary answer of the same subject, never another undo.
    db.execute('''CREATE TRIGGER IF NOT EXISTS answer_journal_undo_target
        BEFORE INSERT ON answer_journal WHEN NEW.undoes_id IS NOT NULL BEGIN
        SELECT RAISE(ABORT,'An undo must name an answer of the same subject that is not itself an undo.')
        WHERE NOT EXISTS (SELECT 1 FROM answer_journal
            WHERE id=NEW.undoes_id AND subject=NEW.subject AND undoes_id IS NULL);
        END''')
    for table, message in (
            ('answer_journal', 'The answer journal is append-only; write an undo row instead.'),
            ('answer_baselines', 'A baseline is saved once and never changed.')):
        for action in ('UPDATE', 'DELETE'):
            db.execute(f'''CREATE TRIGGER IF NOT EXISTS {table}_immutable_{action.lower()}
                BEFORE {action} ON {table} BEGIN SELECT RAISE(ABORT,'{message}'); END''')


def _answer(row):
    if row is None:
        return None
    answer = dict(row)
    answer['value'] = json.loads(answer['value'])
    answer['touched'] = json.loads(answer['touched'])
    return answer


def effective_answers(db, subject):
    """Answers for a subject that no undo row names, oldest first."""
    rows = db.execute('''SELECT * FROM answer_journal a
        WHERE a.subject=? AND a.undoes_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM answer_journal u WHERE u.undoes_id=a.id)
        ORDER BY a.id''', (subject,)).fetchall()
    return [_answer(row) for row in rows]


def effective_answer(db, subject, kind=None):
    """The newest answer for a subject that has not been undone, or None."""
    answers = [a for a in effective_answers(db, subject) if kind is None or a['kind'] == kind]
    return answers[-1] if answers else None


def baseline(db, table_name, row_id):
    """Owner-writable fields of a row as first saved, or None."""
    row = db.execute('SELECT fields FROM answer_baselines WHERE table_name=? AND row_id=?',
                     (table_name, row_id)).fetchone()
    return json.loads(row[0]) if row else None


def rejected_pairs(db):
    """Pairs the owner rejected, as frozensets of two subjects.

    A rejection answer is kind 'reject_match' on one subject with value {"other": <subject>}.
    Undoing it makes the pair eligible again.
    """
    pairs = set()
    for row in db.execute("""SELECT a.subject,a.value FROM answer_journal a
        WHERE a.kind='reject_match' AND a.undoes_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM answer_journal u WHERE u.undoes_id=a.id)"""):
        other = json.loads(row[1]).get('other') if isinstance(json.loads(row[1]), dict) else None
        if other:
            pairs.add(frozenset((row[0], other)))
    return pairs
