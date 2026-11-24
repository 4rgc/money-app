"""Conservative, versioned merchant-core suggestions (never category confidence)."""
import difflib
import json
import re
import unicodedata

MATCHING_VERSION = 'merchant-core-v2'
_QUALIFIERS = {
    'purchase', 'debit', 'credit', 'visa', 'mastercard', 'interac', 'pos',
    'online', 'payment', 'autopay', 'autoload', 'autoreload', 'reload',
}


def alias_key(description):
    """Normalize full alias text without collapsing distinct aliases to a core."""
    return unicodedata.normalize('NFKC', description).casefold().strip()


def ledger_context(raw):
    """Extract merchant context consistently from an imported statement row."""
    country_text = next((raw.get(key, '') for key in ('Country', 'Merchant Country')
                         if raw.get(key)), '')
    country = {'ca': 'CA', 'canada': 'CA', 'can': 'CA',
               'jp': 'JP', 'japan': 'JP'}.get(country_text.strip().casefold(), '')
    return {
        'location': next((raw[key] for key in (
            'Location', 'Merchant Location', 'City', 'Sub-description',
            'Sub Description') if raw.get(key)), '')[:500],
        'country': country,
        'source_type': next((raw[key] for key in (
            'Transaction Type', 'Type of Transaction', 'Type') if raw.get(key)), '')[:100],
    }


def core(description, location=''):
    """Return a review-only core; numeric identity tokens and Japanese marks survive."""
    value = unicodedata.normalize('NFKC', description).casefold()
    value = re.sub(r'\b(?:store|str|location|loc|terminal|term|reference|ref|txn|transaction|no)\s*#?\s*\d+\b', ' ', value)
    value = re.sub(r'#\s*\d+\b', ' ', value)
    value = re.sub(r'(?<=\w)\s*\*\s*', ' ', value)
    # Fold Latin accents only, retaining combining marks used by Japanese text.
    folded = []
    for char in value:
        decomposed = unicodedata.normalize('NFD', char)
        folded.append(decomposed[0] if decomposed != char and decomposed[0].isascii()
                      and decomposed[0].isalpha() else char)
    tokens = [''.join(c if unicodedata.category(c)[0] in 'LMN' else ' '
                      for c in ''.join(folded)).split()]
    tokens = tokens[0]
    loc = re.sub(r'\s+', ' ', unicodedata.normalize('NFKC', location).casefold()).split()
    if loc and len(tokens) > len(loc) and tokens[-len(loc):] == loc:
        tokens = tokens[:-len(loc)]
    if tokens and ((tokens[-1].isdigit() and len(tokens[-1]) >= 6)
                   or (len(tokens[-1]) >= 8 and sum(c.isdigit() for c in tokens[-1]) >= 2
                       and any(c.isalpha() for c in tokens[-1]))):
        tokens.pop()
    while tokens:
        if len(tokens) >= 2 and tokens[-2:] in (['auto','load'],['auto','reload']):
            tokens=tokens[:-2]
        elif tokens[-1] in _QUALIFIERS:
            tokens.pop()
        else:
            break
    return ' '.join(tokens)


def branch_match(anchor, candidate):
    """Match a distinctive complete token sequence followed by branch text."""
    left, right = anchor.split(), candidate.split()
    if not left or len(right) <= len(left) or right[:len(left)] != left:
        return False
    return (len(left[0]) >= 8 and left[0].isalpha()
            and all(token.isalpha() for token in right))


def branch_proof_key(anchor, candidate, *, account='', institution='', country='',
                     direction='', source_type='', location=''):
    return json.dumps([anchor, candidate, account, institution, country,
                       direction, source_type, location], ensure_ascii=False,
                      separators=(',', ':'))


def branch_place_proofs(db, *, description, location='', account='', institution='',
                        country='', direction='', source_type='', index_path=None):
    """Build bounded, pre-commit place evidence for a unique eligible anchor."""
    if not index_path:
        return {}
    rows = db.execute('''SELECT * FROM confirmed_category_rules WHERE source='ledger'
      AND source_hash='' AND active=1 AND match_scope='branches'
      AND account_scope=? AND institution_scope=? AND country_scope=?
      AND direction_scope=? AND source_type_scope=? AND matching_version=? LIMIT 101''',
      (account,institution,country,direction,source_type,MATCHING_VERSION)).fetchall()
    candidate = core(description, location)
    matched = [row for row in rows if branch_match(row['core'], candidate)]
    if len(rows) > 100 or len(matched) != 1:
        return {}
    from money.merchant_index import corroborate_branch
    proof = corroborate_branch(index_path, matched[0]['core'], candidate, location, country)
    proof['rule_revision'] = matched[0]['revision']
    return {str(matched[0]['id']): proof}


def suggest(description, known_cores, location=''):
    """Match exact cores or report cautious fuzzy/ambiguous suggestions."""
    candidate = core(description, location)
    if not candidate:
        return {'status': 'ambiguous', 'method': 'none', 'reason': 'insufficient_merchant_text',
                'core': candidate, 'version': MATCHING_VERSION}
    if candidate in known_cores:
        return {'status': 'confirmed', 'method': 'exact_core', 'reason': 'confirmed_category_rule',
                'core': candidate, 'version': MATCHING_VERSION}
    scored = sorted(((difflib.SequenceMatcher(None, candidate, item).ratio(), item)
                     for item in set(known_cores) if item), reverse=True)
    if scored and scored[0][0] >= .90:
        ambiguous = len(scored) > 1 and scored[0][0] - scored[1][0] < .06
        return {'status': 'ambiguous' if ambiguous else 'proposed', 'method': 'fuzzy',
                'reason': 'multiple_similar_cores' if ambiguous else 'unconfirmed_similar_core',
                'core': candidate, 'version': MATCHING_VERSION,
                'candidate_core': scored[0][1], 'score': round(scored[0][0], 3)}
    return {'status': 'proposed', 'method': 'new_core', 'reason': 'unconfirmed_merchant_core',
            'core': candidate, 'version': MATCHING_VERSION}


def confirmed_category_for(db, *, description, location='', account='', institution='',
                           country='', direction='', source_type='', places_proofs=None,
                           places_required=False):
    """Resolve one unambiguous exact/branch rule with matching context and proof."""
    candidate=core(description,location)
    rows=db.execute('''SELECT * FROM confirmed_category_rules WHERE source='ledger' AND active=1
      AND source_hash='' AND account_scope=? AND institution_scope=?
      AND country_scope=? AND direction_scope=? AND source_type_scope=?
      AND matching_version=? LIMIT 101''',
      (account,institution,country,direction,source_type,MATCHING_VERSION)).fetchall()
    if len(rows) > 100:
        return None
    rows = [row for row in rows if row['core'] == candidate or
            (row['match_scope'] == 'branches' and branch_match(row['core'], candidate))]
    # More than one anchor is ambiguous even if categories agree; never pick a
    # longer/shorter anchor or rely on database row order.
    if len(rows) != 1:
        return None
    rule = rows[0]
    if alias_is_excluded(db, rule['id'], description):
        return None
    if rule['core'] != candidate and rule['match_scope'] == 'branches':
        key=branch_proof_key(rule['core'],candidate,account=account,institution=institution,
                             country=country,direction=direction,source_type=source_type,
                             location=location)
        proof = ((places_proofs or {}).get(str(rule['id']))
                 or (places_proofs or {}).get(key)
                 or (places_proofs or {}).get(rule['core']))
        if proof is None and places_required:
            return None
        if (proof is not None and proof.get('rule_revision') is not None
                and proof.get('rule_revision') != rule['revision']):
            return None
        proof = proof or {'status': 'unavailable', 'method': 'index_not_configured'}
        if proof.get('status') in ('conflict', 'ambiguous'):
            return None
        result = dict(rule)
        result['_match_method'] = 'whole_token_branch'
        result['_places_evidence'] = proof
        return result
    result = dict(rule)
    result['_match_method'] = 'exact_core'
    result['_places_evidence'] = {'status': 'not_consulted', 'method': 'exact_core'}
    return result


def alias_is_excluded(db, rule_id, description):
    key=unicodedata.normalize('NFKC',description).casefold().strip()
    return any(unicodedata.normalize('NFKC',alias['description']).casefold().strip()==key
               for alias in db.execute('''SELECT description FROM confirmed_merchant_aliases
                 WHERE rule_id=? AND active=0''',(rule_id,)).fetchall())
