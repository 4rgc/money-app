"""Metrics for confirmed, merchant-disjoint retrieval examples."""


def retrieval_metrics(examples, retrieve, *, ks=(1, 5, 10)):
    """Report country-separated Recall@K, MRR and candidate misses.

    Each example must contain ``description``, confirmed ``merchant_id`` and
    ``country`` (CA or JP). The caller owns the held-out split and supplies a
    retrieval function returning candidates in ranked order.
    """
    ks = tuple(ks)
    if not ks or any(not isinstance(k, int) or isinstance(k, bool) or k < 1 for k in ks):
        raise ValueError('ks must contain positive integers.')
    examples = list(examples)
    for number, example in enumerate(examples, 1):
        if not isinstance(example, dict):
            raise ValueError(f'Example {number} must be a mapping.')
        if example.get('country') not in {'CA', 'JP'}:
            raise ValueError(f'Example {number}: country must be CA or JP.')
        if not isinstance(example.get('description'), str) or not example['description'].strip():
            raise ValueError(f'Example {number}: description must be non-empty text.')
        if not isinstance(example.get('merchant_id'), str) or not example['merchant_id'].strip():
            raise ValueError(f'Example {number}: merchant_id must be non-empty text.')
    report = {}
    for country in ('CA', 'JP'):
        rows = [example for example in examples if example.get('country') == country]
        hits = {k: 0 for k in ks}
        reciprocal_rank_total = 0.0
        misses = 0
        for example in rows:
            candidates = retrieve(example['description'], country, max(ks))
            ids = [candidate['id'] for candidate in candidates]
            # Retrieval adapters may return more than requested; evaluate only
            # the promised top-K window.
            ids = ids[:max(ks)]
            try:
                rank = ids.index(example['merchant_id']) + 1
            except ValueError:
                misses += 1
                continue
            reciprocal_rank_total += 1 / rank
            for k in ks:
                if rank <= k:
                    hits[k] += 1
        count = len(rows)
        report[country] = {
            'sample_size': count,
            'recall_at': {str(k): (hits[k] / count if count else None) for k in ks},
            'mean_reciprocal_rank': reciprocal_rank_total / count if count else None,
            'candidate_misses': misses,
        }
    return report
