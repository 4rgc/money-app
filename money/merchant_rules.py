"""Persistent, explicit user merchant knowledge for the local ledger."""
import re
import unicodedata

from money.normalization import NORMALIZATION_VERSION


def primary_description(value):
    """Conservative full-description key; never strips prefixes or tokens."""
    return re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', value).casefold()).strip()


def create_merchant(db, name, country=''):
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 200:
        raise ValueError('Merchant name is required (up to 200 characters).')
    if country not in ('', 'CA', 'JP'):
        raise ValueError('Country must be CA, JP or blank.')
    cursor = db.execute('INSERT INTO user_merchants(canonical_name,country) VALUES(?,?)',
                        (name.strip(), country))
    return {'source': 'user', 'id': str(cursor.lastrowid), 'name': name.strip(), 'country': country}


def _identity(db, merchant):
    if merchant is None:
        return None
    if not isinstance(merchant, dict) or set(merchant) - {'source', 'id', 'name', 'country'}:
        raise ValueError('Merchant identity must be an object with source and id.')
    source, identifier = merchant.get('source'), merchant.get('id')
    if source not in ('public', 'user') or not isinstance(identifier, (str, int)) or isinstance(identifier, bool):
        raise ValueError('Invalid merchant identity.')
    identifier = str(identifier)
    if not identifier or len(identifier) > 200:
        raise ValueError('Invalid merchant identity.')
    if source == 'user':
        if not identifier.isdecimal() or not db.execute(
                'SELECT 1 FROM user_merchants WHERE id=?', (int(identifier),)).fetchone():
            raise ValueError('User merchant does not exist.')
    return {'source': source, 'id': identifier}


def save_rule(db, *, scope, value, category='', merchant=None, account='', institution='',
              always_review=False, remember_for_merchant=False):
    if scope not in ('exact_description', 'merchant'):
        raise ValueError('Rule scope must be exact_description or merchant.')
    if type(always_review) is not bool or type(remember_for_merchant) is not bool:
        raise ValueError('Rule flags must be boolean.')
    if scope == 'merchant' and not remember_for_merchant:
        raise ValueError('Select remember for merchant to save a reusable merchant rule.')
    if (not isinstance(account, str) or not isinstance(institution, str)
            or len(account) > 100 or len(institution) > 100):
        raise ValueError('Scopes must be text.')
    if not isinstance(category, str):
        raise ValueError('Category must be text.')
    category = category.strip()
    if category == 'Uncategorized':
        category = ''
    if len(category) > 100:
        raise ValueError('Category must be at most 100 characters.')
    identity = _identity(db, merchant)
    if not always_review and not category and not identity:
        raise ValueError('Provide a category, a confirmed merchant, or an always-review rule.')
    if scope == 'exact_description':
        key = primary_description(value) if isinstance(value, str) else ''
        if not key:
            raise ValueError('A full description is required.')
        db.execute('''INSERT INTO exact_description_mappings
          (normalized_description,normalization_version,account_scope,institution_scope,
           merchant_source,merchant_id,category,always_review) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(normalized_description,normalization_version,account_scope,institution_scope)
          DO UPDATE SET merchant_source=excluded.merchant_source,merchant_id=excluded.merchant_id,
          category=excluded.category,always_review=excluded.always_review''',
           (key, NORMALIZATION_VERSION, account.strip(), institution.strip(),
            identity['source'] if identity else '', identity['id'] if identity else '',
            category, int(always_review)))
    else:
        if not identity:
            raise ValueError('Choose an established merchant identity.')
        key = primary_description(value) if isinstance(value, str) else ''
        if not key:
            raise ValueError('A full description is required to establish this merchant identity.')
        db.execute('''INSERT INTO merchant_scope_rules
          (merchant_source,merchant_id,account_scope,institution_scope,category,always_review)
          VALUES(?,?,?,?,?,?) ON CONFLICT(merchant_source,merchant_id,account_scope,institution_scope)
          DO UPDATE SET category=excluded.category,always_review=excluded.always_review''',
          (identity['source'], identity['id'], account.strip(), institution.strip(),
           category, int(always_review)))
        # The exact mapping is the explicit identity confirmation point. It
        # establishes identity before a future merchant-scope default can apply.
        db.execute('''INSERT INTO exact_description_mappings
          (normalized_description,normalization_version,account_scope,institution_scope,
           merchant_source,merchant_id,category,always_review) VALUES(?,?,?,?,?,?,?,?)
          ON CONFLICT(normalized_description,normalization_version,account_scope,institution_scope)
          DO UPDATE SET merchant_source=excluded.merchant_source,merchant_id=excluded.merchant_id,
          category=excluded.category,always_review=excluded.always_review''',
          (key, NORMALIZATION_VERSION, account.strip(), institution.strip(),
           identity['source'], identity['id'], category, int(always_review)))
    return {'saved': True, 'scope': scope, 'category': category, 'always_review': always_review}


def resolve(db, description, *, account='', institution='', merchant=None, details=''):
    """Return a conservative saved outcome, or None when no unambiguous rule applies.

    A row's details are searched like its description: the description decides first,
    and the details only when the description matches no rule."""
    outcome = _resolve_text(db, description, account=account, institution=institution,
                            merchant=merchant)
    if outcome is None and details and details.strip():
        return _resolve_text(db, details, account=account, institution=institution,
                             merchant=merchant)
    return outcome


def _resolve_text(db, description, *, account='', institution='', merchant=None):
    key = primary_description(description)
    exact = db.execute('''SELECT * FROM exact_description_mappings
      WHERE normalized_description=? AND normalization_version=? AND account_scope IN ('',?)
      AND institution_scope IN ('',?) ORDER BY (account_scope!='')+(institution_scope!='') DESC''',
      (key, NORMALIZATION_VERSION, account, institution)).fetchall()
    identities = []
    for rule in exact:
        if rule['merchant_source'] and rule['merchant_id']:
            identities.append({'source': rule['merchant_source'], 'id': rule['merchant_id']})
    if merchant is not None:
        identities.append(_identity(db, merchant))
    unique_identities = {(item['source'], item['id']) for item in identities}
    merchant = ({'source': next(iter(unique_identities))[0], 'id': next(iter(unique_identities))[1]}
                if len(unique_identities) == 1 else None)
    merchant_rules = []
    if merchant:
        merchant_rules = db.execute('''SELECT * FROM merchant_scope_rules
          WHERE merchant_source=? AND merchant_id=? AND account_scope IN ('',?)
          AND institution_scope IN ('',?) ORDER BY (account_scope!='')+(institution_scope!='') DESC''',
          (merchant['source'], str(merchant['id']), account, institution)).fetchall()
    # A general always-review rule is a veto, including against more-specific
    # accept rules. Contradictory identities/categories never resolve by row order.
    if any(rule['always_review'] for rule in exact + merchant_rules):
        return {'status': 'review', 'reason': 'always_review', 'source': 'user_rule',
                'merchant': merchant}
    if len(unique_identities) > 1:
        return {'status': 'review', 'reason': 'conflicting_merchant_identity',
                'source': 'user_rule', 'merchant': None}
    candidates = exact + merchant_rules
    if not candidates:
        return None
    identities_at_rank = {(r['merchant_source'], r['merchant_id'])
                          for r in candidates if r['merchant_source'] and r['merchant_id']}
    if len(identities_at_rank) > 1:
        return {'status': 'review', 'reason': 'conflicting_merchant_identity',
                'source': 'user_rule', 'merchant': None}
    category_rules = [r for r in candidates if r['category']]
    if not category_rules:
        return {'status': 'confirmed' if merchant else 'review',
                'reason': 'confirmed_user_rule' if merchant else 'no_classification',
                'category': None, 'merchant': merchant, 'source': 'user_rule'}
    specificity = max((bool(r['account_scope']) + bool(r['institution_scope']))
                      for r in category_rules)
    category_peers = [r for r in category_rules
                      if bool(r['account_scope']) + bool(r['institution_scope']) == specificity]
    categories = {r['category'] for r in category_peers}
    if len(categories) > 1:
        return {'status': 'review', 'reason': 'conflicting_rules', 'source': 'user_rule',
                'merchant': merchant}
    category = next(iter(categories), None)
    return {'status': 'confirmed' if category or merchant else 'review',
            'reason': 'confirmed_user_rule' if category or merchant else 'no_classification',
            'category': category, 'merchant': merchant, 'source': 'user_rule'}
