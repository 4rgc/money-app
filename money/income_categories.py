"""Income categories: a stored list, seeded by migration, separate from the fixed expense set."""
import sqlite3

DEFAULT_INCOME_CATEGORIES = ('Salary', 'Interest', 'Gift', 'Other income')
MAX_NAME = 60


def migrate(db):
    db.execute('''CREATE TABLE IF NOT EXISTS income_categories (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 60),
        position INTEGER NOT NULL)''')
    for position, name in enumerate(DEFAULT_INCOME_CATEGORIES, 1):
        db.execute('INSERT OR IGNORE INTO income_categories(name,position) VALUES(?,?)',
                   (name, position))


def _clean(name):
    if not isinstance(name, str):
        raise ValueError('Income category name must be text.')
    name = ' '.join(name.split())
    if not name or len(name) > MAX_NAME:
        raise ValueError(f'Income category name must be 1 to {MAX_NAME} characters.')
    return name


def list_income_categories(db):
    return [row[0] for row in db.execute(
        'SELECT name FROM income_categories ORDER BY position,id')]


def add_income_category(db, name):
    name = _clean(name)
    try:
        with db:
            db.execute('''INSERT INTO income_categories(name,position)
                VALUES(?,(SELECT COALESCE(MAX(position),0)+1 FROM income_categories))''', (name,))
    except sqlite3.IntegrityError:
        raise ValueError('That income category already exists.') from None
    return list_income_categories(db)


def rename_income_category(db, old, new):
    new = _clean(new)
    try:
        with db:
            changed = db.execute('UPDATE income_categories SET name=? WHERE name=?',
                                 (new, old)).rowcount
    except sqlite3.IntegrityError:
        raise ValueError('That income category already exists.') from None
    if not changed:
        raise ValueError('Unknown income category.')
    return list_income_categories(db)
