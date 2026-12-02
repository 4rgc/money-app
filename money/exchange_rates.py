"""Public bulk reference rates; purchase-date lookups never leave the desktop."""
import hashlib
import json
import re
import sqlite3
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, localcontext
from fractions import Fraction
from urllib.error import URLError
from zoneinfo import ZoneInfo
from urllib.request import HTTPRedirectHandler, Request, build_opener

from money.planning import Conflict, read_snapshot, unique_json_object


MAX_RESPONSE_BYTES = 16 * 1024 * 1024
HISTORY_START = date(2017, 1, 1)
SERIES = {'FXUSDCAD': 'USD', 'FXEURCAD': 'EUR', 'FXGBPCAD': 'GBP', 'FXJPYCAD': 'JPY'}
URL = 'https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json'
HOLIDAY_URL = 'https://www.bankofcanada.ca/?feed=ical&content_type=upcoming-events&utility=bank-holidays'
MAX_PRECEDING_DAYS = 7
MAX_HOLIDAY_EVENTS = 2000
MAX_HOLIDAY_FIELD = 1000
OTTAWA = 'America/Toronto'
RATE_ERROR = 'Public exchange rates could not be refreshed. Cached data was retained.'
HOLIDAY_ERROR = 'Bank of Canada holidays could not be refreshed. Previously stored holidays were retained.'


def _day(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError('Rate date must be YYYY-MM-DD.')
    return date.fromisoformat(value)


def _unescape(value):
    return re.sub(r'\\([\\;,nN])', lambda m: '\n' if m.group(1) in 'nN' else m.group(1), value)


def _split_property(line):
    quoted = False
    for index, char in enumerate(line):
        if char == '"':
            quoted = not quoted
        elif char == ':' and not quoted:
            head = line[:index].split(';', 1)
            return head[0].upper(), head[1] if len(head) > 1 else '', line[index + 1:]
    raise ValueError('Malformed calendar property.')


def _holiday_date(value):
    match = re.fullmatch(r'([0-9]{8})(?:T([0-9]{6})(Z)?)?', value.strip())
    if not match:
        raise ValueError('Malformed holiday date.')
    try:
        if match.group(3):
            stamp = datetime.strptime(match.group(1) + match.group(2), '%Y%m%d%H%M%S')
            day = stamp.replace(tzinfo=timezone.utc).astimezone(ZoneInfo(OTTAWA)).date()
        else:
            day = datetime.strptime(match.group(1), '%Y%m%d').date()
    except KeyError:
        raise ValueError('Ottawa time zone data is unavailable.') from None
    if not 2000 <= day.year <= 2100:
        raise ValueError('Holiday date is out of range.')
    return day


def parse_holidays(body):
    """Strict stdlib reader for the Bank's iCalendar holiday feed."""
    text = body.decode('utf-8-sig')
    lines = []
    for raw in text.replace('\r\n', '\n').replace('\r', '\n').split('\n'):
        if raw[:1] in (' ', '\t'):
            if not lines:
                raise ValueError('Calendar starts with a folded line.')
            lines[-1] += raw[1:]
        elif raw:
            lines.append(raw)
    if not lines or lines[0].strip().upper() != 'BEGIN:VCALENDAR' or lines[-1].strip().upper() != 'END:VCALENDAR':
        raise ValueError('Not a calendar document.')
    stack, event, events = [], None, {}
    for line in lines:
        name, _, value = _split_property(line)
        if name == 'BEGIN':
            stack.append(value.strip().upper())
            if stack[-1] == 'VEVENT':
                if stack[:-1] != ['VCALENDAR']:
                    raise ValueError('Misplaced calendar event.')
                event = {}
        elif name == 'END':
            if not stack or stack.pop() != value.strip().upper():
                raise ValueError('Unbalanced calendar blocks.')
            if value.strip().upper() == 'VEVENT':
                if not all(k in event for k in ('UID', 'DTSTART', 'SUMMARY')):
                    raise ValueError('Calendar event is missing UID, DTSTART or SUMMARY.')
                row = {'uid': _unescape(event['UID']).strip(),
                       'date': _holiday_date(event['DTSTART']).isoformat(),
                       'summary': _unescape(event['SUMMARY']).strip(),
                       'description': _unescape(event['DESCRIPTION']).strip() if 'DESCRIPTION' in event else ''}
                if not row['uid'] or not row['summary'] or any(
                        len(row[k]) > MAX_HOLIDAY_FIELD for k in row):
                    raise ValueError('Calendar event has an empty or oversized field.')
                key = (row['uid'], row['date'])
                if events.get(key, row) != row:
                    raise ValueError('Conflicting duplicate calendar event.')
                events[key] = row
                if len(events) > MAX_HOLIDAY_EVENTS:
                    raise ValueError('Calendar has too many events.')
                event = None
        elif event is not None and stack[-1] == 'VEVENT' and name in ('UID', 'DTSTART', 'SUMMARY', 'DESCRIPTION'):
            if name in event:
                raise ValueError('Calendar event repeats a property.')
            event[name] = value
    if stack or not events:
        raise ValueError('Calendar has no complete holiday events.')
    return sorted(events.values(), key=lambda r: (r['date'], r['uid']))


def holiday_applies(description):
    """Whether a feed holiday closes the Bank's Ottawa Head Office."""
    text = description.strip()
    if re.match(r'national holiday\b', text, re.I):
        return True
    match = re.match(r'provincial holiday\s*:(.*)', text, re.I | re.S)
    return bool(match and re.search(r'\bOntario\b', match.group(1)))


class NoRateRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise URLError('Unexpected public rate-provider redirect.')


class BankOfCanadaProvider:
    def __init__(self, *, clock=date.today, open_url=None):
        self.clock = clock
        self.open_url = open_url or build_opener(NoRateRedirects()).open

    def _get(self, url, content_type):
        """One bounded GET to a fixed public URL; the response must come from that exact URL."""
        request = Request(url, headers={'Accept': content_type, 'User-Agent': 'money-app-public-rates/1'})
        with self.open_url(request, timeout=10) as response:
            if response.status != 200:
                raise ValueError('Unexpected public-provider status.')
            if response.headers.get('Content-Type', '').split(';')[0].strip() != content_type:
                raise ValueError('Unexpected public-provider content type.')
            if hasattr(response, 'geturl') and response.geturl() != url:
                raise ValueError('Unexpected public-provider response URL.')
            body = response.read(MAX_RESPONSE_BYTES + 1)
        if len(body) > MAX_RESPONSE_BYTES:
            raise ValueError('Public provider response exceeds its size limit.')
        return body

    def fetch_holidays(self):
        holidays = parse_holidays(self._get(HOLIDAY_URL, 'text/calendar'))
        canonical = json.dumps(holidays, sort_keys=True, separators=(',', ':')).encode()
        return {'content_sha256': hashlib.sha256(canonical).hexdigest(), 'holidays': holidays}

    def fetch(self):
        today = self.clock()
        if type(today) is not date or today < HISTORY_START:
            raise ValueError('Public rate retrieval date is unsupported.')
        url = f'{URL}?start_date={HISTORY_START.isoformat()}&end_date={today.isoformat()}'
        body = self._get(url, 'application/json')
        payload = json.loads(body.decode('utf-8'), object_pairs_hook=unique_json_object)
        if not isinstance(payload, dict) or not isinstance(payload.get('seriesDetail'), dict):
            raise ValueError('Invalid public rate metadata.')
        for series, currency in SERIES.items():
            metadata = payload['seriesDetail'].get(series)
            if (not isinstance(metadata, dict) or metadata.get('label') != currency + '/CAD'
                    or metadata.get('dateFormat') != 'daily'
                    or not isinstance(metadata.get('metadata'), dict)
                    or metadata['metadata'].get('frequency') != 'Business daily'):
                raise ValueError('Unsupported public rate series or direction.')
        observations = payload.get('observations')
        if not isinstance(observations, list) or not 1 <= len(observations) <= 10000:
            raise ValueError('Invalid public rate observations.')
        rows, dates = [], set()
        for observed in observations:
            if not isinstance(observed, dict):
                raise ValueError('Invalid public rate observation.')
            day = _day(observed.get('d'))
            if day in dates or not HISTORY_START <= day <= today:
                raise ValueError('Duplicate or out-of-range public rate date.')
            dates.add(day)
            for series, currency in SERIES.items():
                cell = observed.get(series)
                if cell is None:
                    continue
                rate = cell.get('v') if isinstance(cell, dict) else None
                if (not isinstance(rate, str)
                        or not re.fullmatch(r'(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,12})?', rate)
                        or Decimal(rate) <= 0):
                    raise ValueError('Missing or invalid public rate value.')
                rows.append((series, currency, 'CAD', day.isoformat(), rate))
        return {'content_sha256': hashlib.sha256(body).hexdigest(), 'observations': rows}


class ExchangeRates:
    def __init__(self, db, *, provider=None, clock=None):
        self.db = db
        self.provider = provider or BankOfCanadaProvider()
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    def _head(self):
        row = self.db.execute('SELECT rowid AS sequence,* FROM fx_rate_batches ORDER BY rowid DESC LIMIT 1').fetchone()
        return dict(row) if row else None

    def _holiday_head(self):
        row = self.db.execute('SELECT * FROM fx_holiday_batches ORDER BY rowid DESC LIMIT 1').fetchone()
        return dict(row) if row else None

    def status(self, holiday_error=None):
        with read_snapshot(self.db):
            head = self._head()
            bounds = self.db.execute('''SELECT count(*) count,min(rate_date) first_date,max(rate_date) last_date
                FROM fx_rate_observations WHERE batch_id=?''',
                (head['id'] if head else None,)).fetchone()
            holiday_head = self._holiday_head()
            holidays = self.db.execute('''SELECT count(DISTINCT holiday_date) count,min(holiday_date) first_date,
                max(holiday_date) last_date FROM fx_holidays''').fetchone()
            return {
                'provider': 'bank-of-canada', 'available': bool(head),
                'batch_id': head['id'] if head else None,
                'retrieved_at': head['retrieved_at'] if head else None,
                'observation_count': bounds['count'], 'first_date': bounds['first_date'],
                'last_date': bounds['last_date'], 'history_start': HISTORY_START.isoformat(),
                'supported_currencies': ['CAD', *SERIES.values()],
                'holidays_available': bool(holiday_head),
                'holidays_retrieved_at': holiday_head['retrieved_at'] if holiday_head else None,
                'holiday_count': holidays['count'],
                'holiday_first_date': holidays['first_date'], 'holiday_last_date': holidays['last_date'],
                'holiday_error': holiday_error,
            }

    def refresh(self):
        if self.db.in_transaction:
            raise Conflict('Public rates cannot be fetched inside a financial write transaction.')
        rates = self._refresh_rates()
        holidays = self._refresh_holidays()
        return {**rates, 'holidays': holidays, 'cache': self.status(holiday_error=holidays['error'])}

    def _retrieved_at(self):
        now = self.clock()
        if not isinstance(now, datetime) or now.utcoffset() is None:
            raise ValueError('Rate retrieval time must have an explicit offset.')
        return now.astimezone(timezone.utc).isoformat()

    def _refresh_rates(self):
        head = self._head()
        before_id = head['id'] if head else None
        try:
            fetched = self.provider.fetch()
            retrieved_at = self._retrieved_at()
            changed = False
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                current = self._head()
                if (current['id'] if current else None) != before_id:
                    raise Conflict('Public rate cache changed during retrieval. Refresh again.')
                if not current or current['content_sha256'] != fetched['content_sha256']:
                    batch_id = hashlib.sha256(
                        (fetched['content_sha256'] + retrieved_at + uuid.uuid4().hex).encode()).hexdigest()
                    self.db.execute('''INSERT INTO fx_rate_batches
                        (id,provider,retrieved_at,content_sha256) VALUES(?,'bank-of-canada',?,?)''',
                        (batch_id, retrieved_at, fetched['content_sha256']))
                    self.db.executemany('''INSERT INTO fx_rate_observations
                        (batch_id,series,base_currency,quote_currency,rate_date,rate_decimal)
                        VALUES(?,?,?,?,?,?)''', [(batch_id, *row) for row in fetched['observations']])
                    changed = True
            return {'refreshed': True, 'changed': changed, 'error': None, 'checked_at': retrieved_at}
        except (OSError, ValueError, sqlite3.DatabaseError):
            return {'refreshed': False, 'changed': False, 'error': RATE_ERROR, 'checked_at': None}

    def _refresh_holidays(self):
        """A failure here never undoes the rate refresh; older holiday batches stay in the record."""
        head = self._holiday_head()
        before_id = head['id'] if head else None
        try:
            fetched = self.provider.fetch_holidays()
            retrieved_at = self._retrieved_at()
            changed = False
            with self.db:
                self.db.execute('BEGIN IMMEDIATE')
                current = self._holiday_head()
                if (current['id'] if current else None) != before_id:
                    raise Conflict('Holiday cache changed during retrieval. Refresh again.')
                if not current or current['content_sha256'] != fetched['content_sha256']:
                    batch_id = hashlib.sha256(
                        (fetched['content_sha256'] + retrieved_at + uuid.uuid4().hex).encode()).hexdigest()
                    self.db.execute('''INSERT INTO fx_holiday_batches
                        (id,provider,retrieved_at,content_sha256) VALUES(?,'bank-of-canada',?,?)''',
                        (batch_id, retrieved_at, fetched['content_sha256']))
                    self.db.executemany('''INSERT INTO fx_holidays
                        (batch_id,uid,holiday_date,summary,description) VALUES(?,?,?,?,?)''',
                        [(batch_id, h['uid'], h['date'], h['summary'], h['description'])
                         for h in fetched['holidays']])
                    changed = True
            return {'refreshed': True, 'changed': changed, 'error': None, 'checked_at': retrieved_at}
        except (OSError, ValueError, sqlite3.DatabaseError):
            return {'refreshed': False, 'changed': False, 'error': HOLIDAY_ERROR, 'checked_at': None}

    def _closed_through(self, latest, requested):
        """Holiday ids covering every weekday after the latest rate through the request, else None."""
        if (requested - latest).days > MAX_PRECEDING_DAYS:
            return None
        known = {}
        for row in self.db.execute('''SELECT id,holiday_date,description FROM fx_holidays
                WHERE holiday_date>? AND holiday_date<=? ORDER BY id''',
                (latest.isoformat(), requested.isoformat())):
            if holiday_applies(row['description']):
                known.setdefault(row['holiday_date'], []).append(row['id'])
        ids, day = [], latest + timedelta(days=1)
        while day <= requested:
            if day.weekday() < 5:
                if day.isoformat() not in known:
                    return None
                ids.extend(known[day.isoformat()])
            day += timedelta(days=1)
        return ids

    def lookup(self, base, quote, requested_date):
        supported = {'CAD', *SERIES.values()}
        if not isinstance(base, str) or base not in supported or not isinstance(quote, str) or quote not in supported:
            raise ValueError('Unsupported reference-rate currency pair.')
        requested = _day(requested_date)
        result = {
            'status': 'unavailable', 'provider': 'bank-of-canada',
            'base_currency': base, 'quote_currency': quote, 'requested_date': requested_date,
            'rate_date': None, 'used_preceding_business_day': False, 'fallback_basis': None,
            'rate_numerator': None, 'rate_denominator': None, 'rate_decimal': None,
            'reason': 'no_cache', 'observation_ids': [], 'observations': [], 'holiday_ids': [],
        }
        with read_snapshot(self.db):
            observations = []
            target = requested
            if base != quote:
                head = self._head()
                if not head:
                    return result
                result['reason'] = 'no_observation'
                needed = {currency for currency in (base, quote) if currency != 'CAD'}
                def published(day):
                    return self.db.execute('''SELECT 1 FROM fx_rate_observations
                        WHERE batch_id=? AND rate_date=?''', (head['id'], day.isoformat())).fetchone()
                def read(day):
                    return [dict(row) for row in self.db.execute('''SELECT * FROM fx_rate_observations
                        WHERE batch_id=? AND rate_date=? AND base_currency IN (?,?)
                        ORDER BY base_currency''', (head['id'], day.isoformat(), base, quote))]
                latest = self.db.execute('SELECT max(rate_date) FROM fx_rate_observations WHERE batch_id=?',
                                         (head['id'],)).fetchone()[0]
                if latest is None:
                    return result
                latest = date.fromisoformat(latest)
                if not published(requested):
                    if requested <= latest:
                        # The published series is the record: the Bank did not publish this day.
                        previous = self.db.execute('''SELECT max(rate_date) FROM fx_rate_observations
                            WHERE batch_id=? AND rate_date<?''', (head['id'], requested.isoformat())).fetchone()[0]
                        if previous is None:
                            return result
                        target = date.fromisoformat(previous)
                        if (requested - target).days > MAX_PRECEDING_DAYS:
                            result['reason'] = 'publication_gap'
                            return result
                        result['fallback_basis'] = 'published_series'
                    else:
                        ids = self._closed_through(latest, requested)
                        if ids is None:
                            result['reason'] = 'not_yet_published'
                            return result
                        target = latest
                        result.update(fallback_basis='official_holiday_calendar', holiday_ids=ids)
                observations = read(target)
                if {row['base_currency'] for row in observations} != needed:
                    result.update(reason='missing_series', fallback_basis=None, holiday_ids=[])
                    return result
            by_currency = {row['base_currency']: Fraction(row['rate_decimal']) for row in observations}
            by_currency['CAD'] = Fraction(1)
            ratio = Fraction(1) if base == quote else by_currency[base] / by_currency[quote]
            with localcontext() as context:
                context.prec = 40
                display = format(Decimal(ratio.numerator) / Decimal(ratio.denominator), 'f')
            result.update(status='available', reason=None, rate_date=target.isoformat(),
                          used_preceding_business_day=target != requested,
                          rate_numerator=str(ratio.numerator), rate_denominator=str(ratio.denominator),
                          rate_decimal=display, observation_ids=[row['id'] for row in observations],
                          observations=observations)
            return result
