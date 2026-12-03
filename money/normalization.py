"""Deterministic merchant-description normalization without evidence loss."""
from dataclasses import dataclass
import re
import unicodedata


NORMALIZATION_VERSION = 'merchant-v1'


# Prefix removal is deliberately scoped to an exact, versioned source profile.
# Every result also retains the unstripped normalized text.
_PROFILE_PREFIXES = {
    'scotiabank-ca-csv-v1': (
        re.compile(r'^(?:pos purchase|debit card purchase)\s*(?:[-:]\s*)?'),
    ),
    'jp-card-csv-v1': (
        re.compile(r'^カード(?:利用|リヨウ)\s*(?:[-:]\s*)?'),
    ),
}


# These processor markers have stable descriptor syntax. They produce extra
# search variants; they never replace the full normalized description.
_PROCESSOR_PREFIXES = (
    re.compile(r'^sq\s*\*\s*'),
    re.compile(r'^paypal\s*\*\s*'),
)


@dataclass(frozen=True)
class NormalizedDescription:
    original: str
    version: str
    variants: tuple[str, ...]

    def as_dict(self):
        return {
            'original': self.original,
            'version': self.version,
            'variants': list(self.variants),
        }


def _collapse_whitespace(value):
    return ' '.join(value.split())


def _search_variant(value):
    characters = []
    for character in value:
        category = unicodedata.category(character)
        characters.append(character if category[0] in {'L', 'M', 'N'} else ' ')
    return _collapse_whitespace(''.join(characters))


def _without_branch_identifier(value):
    # A trailing terminal/branch number is useful evidence, so this only adds a
    # second variant and only when merchant text precedes it.
    if not any(character.isalpha() for character in value):
        return value
    return re.sub(r'\s+(?:#\s*)?\d{3,}$', '', value).strip()


def normalize_description(original, *, source_profile=None):
    """Return the original plus ordered, deduplicated merchant-search variants."""
    if not isinstance(original, str) or not original.strip():
        raise ValueError('Description must be non-empty text.')
    if source_profile is not None and source_profile not in _PROFILE_PREFIXES:
        raise ValueError('Unknown normalization source profile.')

    canonical = _collapse_whitespace(unicodedata.normalize('NFKC', original).casefold())
    candidates = [canonical, _search_variant(canonical)]

    prefix_patterns = list(_PROCESSOR_PREFIXES)
    if source_profile is not None:
        prefix_patterns.extend(_PROFILE_PREFIXES[source_profile])
    for pattern in prefix_patterns:
        stripped = pattern.sub('', canonical, count=1).strip()
        if stripped != canonical and stripped:
            candidates.extend((stripped, _search_variant(stripped)))

    candidates.extend(_without_branch_identifier(value) for value in tuple(candidates))
    variants = tuple(dict.fromkeys(value for value in candidates if value))
    return NormalizedDescription(original, NORMALIZATION_VERSION, variants)
