"""Read UTF-8 statement text as comma- or tab-delimited records."""
import re


_LINE_END = re.compile(r'\r\n|\r|\n')


def _records(source, delimiter):
    separator = re.escape(delimiter)
    # A quoted field may contain delimiters and newlines. A bare field may not contain quotes.
    field = re.compile(
        rf'(?:"(?P<quoted>[^"]*(?:""[^"]*)*)"|(?P<bare>[^{separator}"\r\n]*))'
        rf'(?P<end>{separator}|\r\n|\r|\n|\Z)'
    )
    position = 0
    line = 1
    while position < len(source):
        start_line = line
        fields = []
        while True:
            match = field.match(source, position)
            if not match:
                raise ValueError(f'Row {start_line}: malformed CSV/TSV field.')
            quoted = match['quoted']
            fields.append(match['bare'] if quoted is None else quoted.replace('""', '"'))
            end = match['end']
            if quoted is not None:
                line += sum(1 for _ in _LINE_END.finditer(quoted))
            position = match.end()
            if end != delimiter:
                break
        if fields != [''] or quoted is not None:
            yield start_line, fields
        if end:
            line += 1


def read_statement(source, required):
    """Return the mapped header and records for the single valid dialect."""
    candidates = []
    headers = []
    failures = []
    for delimiter in (',', '\t'):
        records = _records(source, delimiter)
        try:
            _, header = next(records, (1, []))
        except ValueError as error:
            failures.append(error)
            continue
        headers.append(header)
        if not required.issubset(header):
            continue
        try:
            if len(header) != len(set(header)):
                raise ValueError('Duplicate column names; use unique headers.')
            rows = []
            for line, fields in records:
                if len(fields) != len(header):
                    raise ValueError(f'Row {line}: wrong number of fields.')
                if len(rows) == 10_000:
                    raise ValueError('Limit is 10,000 rows per file.')
                rows.append((line, fields))
            candidates.append((header, rows))
        except ValueError as error:
            # Prefer an error from a dialect that matched the requested columns.
            failures.insert(0, error)

    if len(candidates) == 1:
        return candidates[0]
    if candidates:
        raise ValueError('File matches both CSV and TSV. Use an unambiguous export.')
    if failures:
        raise failures[0]
    header = max(headers, key=len, default=[])
    raise ValueError('Column names must match the file. Available: ' + ', '.join(header))
