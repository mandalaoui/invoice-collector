/**
 * Bump when reading or extraction changes (fields, split documents, what a
 * message yields): every message of the month is read again from Gmail.
 * When only the status rules change (classifyInvoice, noticeWithoutInvoice,
 * notInvoiceNotice), bump CLASSIFY_VERSION instead: the next pack sorts the
 * stored rows again from the OCR cache, in one short run.
 */
var EXTRACT_VERSION = '12';
var CLASSIFY_VERSION = '4';

/**
 * Pure extraction. Text in, fields and confidence out.
 * Keywords, the company id, the VAT rate, and the month come from config
 * (the Settings sheet). No Google services.
 */

var HEBREW_FINALS_ = 'ךםןףץ';
var HEBREW_NOT_LAST_ = 'כמנפצ';
var SHIFTED_HEBREW_ = /[\u02a0-\u02ba]/g;
var SHIFTED_HEBREW_OFFSET_ = 0x330;

/** Hebrew that came out as IPA letters (ʤʰʥʮʩʣ): moved back by 0x330. */
function unshiftHebrew_(line) {
  var found = line.match(SHIFTED_HEBREW_) || [];
  if (found.length < 3) return line;
  return line.replace(SHIFTED_HEBREW_, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) + SHIFTED_HEBREW_OFFSET_);
  });
}

/**
 * 1 when a word reads in logical order (final letter last), -1 when it reads
 * reversed (final letter first, or כ/מ/נ/פ/צ last), 0 when it tells nothing.
 * Abbreviations (מע"מ, ח.פ) tell nothing.
 */
function hebrewWordOrder_(token) {
  var core = String(token || '').replace(/^[^\u05d0-\u05ea]+|[^\u05d0-\u05ea]+$/g, '');
  if (!/^[\u05d0-\u05ea]{2,}$/.test(core)) return 0;
  var first = core.charAt(0);
  var last = core.charAt(core.length - 1);
  if (HEBREW_FINALS_.indexOf(first) >= 0 || HEBREW_NOT_LAST_.indexOf(last) >= 0) return -1;
  if (HEBREW_FINALS_.indexOf(last) >= 0) return 1;
  return 0;
}

function lineOrderVotes_(line) {
  var votes = { logical: 0, reversed: 0 };
  var tokens = line.split(/\s+/);
  for (var i = 0; i < tokens.length; i++) {
    var vote = hebrewWordOrder_(tokens[i]);
    if (vote > 0) votes.logical++;
    if (vote < 0) votes.reversed++;
  }
  return votes;
}

/**
 * One reversed word back to logical order. Letters and digits are flipped
 * (כ"הס -> סה"כ, 00.081,1 -> 1,180.00); a word glued to a number keeps
 * the two apart (השרומ204696249 -> מורשה 942696402); punctuation at the
 * edges stays where Drive put it (םכרפסמ: -> מספרכם:). English words and
 * addresses are left alone.
 */
function flipReversedToken_(token, keepDigits) {
  if (!/[\u05d0-\u05ea\d]/.test(token) || /[A-Za-z@]/.test(token)) return token;
  var lead = /^[^\u05d0-\u05ea\d]*/.exec(token)[0];
  var rest = token.slice(lead.length);
  var trail = /[^\u05d0-\u05ea\d]*$/.exec(rest)[0];
  var core = rest.slice(0, rest.length - trail.length);
  var parts = core.match(/\d[\d.,\/:-]*\d|\d|[^\d]+/g) || [];
  var out = '';
  for (var i = 0; i < parts.length; i++) {
    if (i > 0 && /\d/.test(parts[i]) !== /\d/.test(parts[i - 1])) out += ' ';
    out += keepDigits && /\d/.test(parts[i]) ? parts[i] : parts[i].split('').reverse().join('');
  }
  return lead + out + trail;
}

var MIRRORED_PAIRS_ = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' };

/**
 * One word of a mirrored line, read back: the letters and the marks around
 * them turn around, while numbers and Latin words keep their direction.
 */
function unmirrorToken_(token) {
  if (!/[\u05d0-\u05ea]/.test(token)) return token;
  var parts = token.match(/[A-Za-z0-9@][A-Za-z0-9@.,\/:%-]*[A-Za-z0-9@%]|[A-Za-z0-9@]|[^A-Za-z0-9@]/g) || [];
  var out = [];
  for (var i = parts.length - 1; i >= 0; i--) out.push(parts[i].length > 1 ? parts[i] : MIRRORED_PAIRS_[parts[i]] || parts[i]);
  return out.join('');
}

/**
 * A reversed line back to reading order. Drive's conversion reverses each
 * word, digits too, and keeps the word order. A PDF's own text is often the
 * whole line mirrored: the words come in reverse order and numbers and Latin
 * words keep their direction (keepDigits).
 */
function flipReversedLine_(line, keepDigits) {
  if (keepDigits) {
    var lead = /^\s*/.exec(line)[0];
    var words = line.slice(lead.length).split(/\s+/).filter(Boolean);
    return lead + words.reverse().map(unmirrorToken_).join(' ');
  }
  return line
    .split(/(\s+)/)
    .map(function (part) {
      return /^\s+$/.test(part) ? part : flipReversedToken_(part);
    })
    .join('');
}

/** 05/11/2026 or 6,325.00: a number that reads as a date or an amount. */
function wellFormedNumber_(text) {
  return (
    /^(0?[1-9]|[12]\d|3[01])[\/.](0?[1-9]|1[0-2])[\/.](19|20)\d\d$/.test(text) ||
    /^\d{1,3}(,\d{3})+(\.\d\d)?$/.test(text) ||
    /^\d+\.\d\d$/.test(text)
  );
}

/**
 * Whether the digits of numbers are reversed too. Drive's conversion
 * reverses them (00.081 for 180.00), but a PDF's own text often reverses
 * only the letters and keeps 6,325.00 and 05/11/2026 as they are. Decided
 * by which way the dates and amounts read; with no clue, digits are flipped.
 * @param {string[]} lines
 * @return {boolean}
 */
function digitsReversed_(lines) {
  var forward = 0;
  var backward = 0;
  for (var i = 0; i < lines.length; i++) {
    var numbers = lines[i].match(/\d[\d.,\/-]*\d/g) || [];
    for (var n = 0; n < numbers.length; n++) {
      if (wellFormedNumber_(numbers[n])) forward++;
      if (wellFormedNumber_(numbers[n].split('').reverse().join(''))) backward++;
    }
  }
  return backward >= forward;
}

/**
 * Text from Drive in visual order (תינובשח סמ רפסמ for חשבונית מס מספר,
 * digits flipped too, or kept when the text's dates and amounts already
 * read right) back to logical order, word by word; word order is
 * kept. In a document that reads reversed, a line is flipped unless it has
 * more logical words; elsewhere only a line with clearly reversed words is. Shifted Hebrew is moved back first.
 * Logical text comes back unchanged, so running it twice does nothing.
 * @param {string} text
 * @return {string}
 */
function logicalHebrewText(text) {
  var lines = String(text || '')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .split('\n')
    .map(unshiftHebrew_);
  var votes = [];
  var doc = { logical: 0, reversed: 0 };
  var i;
  for (i = 0; i < lines.length; i++) {
    votes.push(lineOrderVotes_(lines[i]));
    doc.logical += votes[i].logical;
    doc.reversed += votes[i].reversed;
  }
  var docReversed = doc.reversed >= 3 && doc.reversed > 2 * doc.logical;
  var flipped = [];
  for (i = 0; i < lines.length; i++) {
    // One stray clue (בעמ with its quote lost) must not flip a normal line.
    var flip = docReversed
      ? votes[i].reversed >= votes[i].logical
      : votes[i].reversed >= 2 && votes[i].reversed > 2 * votes[i].logical;
    if (flip) flipped.push(i);
  }
  if (!flipped.length) return lines.join('\n');
  var keepDigits = !digitsReversed_(flipped.map(function (k) {
    return lines[k];
  }));
  for (i = 0; i < flipped.length; i++) lines[flipped[i]] = flipReversedLine_(lines[flipped[i]], keepDigits);
  return lines.join('\n');
}

function normalizeExtractText(text) {
  return String(text || '')
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/[״”“]/g, '"')
    .replace(/[׳‘’]/g, "'")
    // בע''מ and סה''כ, written with two single marks.
    .replace(/([\u05d0-\u05ea])''(?=[\u05d0-\u05ea])/g, '$1"')
    .replace(/מס'/g, 'מספר')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ ]*\n[ ]*/g, '\n')
    .trim();
}

function foldExtract_(text) {
  return normalizeExtractText(text).toLowerCase();
}

function squashExtract_(text) {
  return foldExtract_(text).replace(/\s/g, '');
}

function reverseExtract_(text) {
  return String(text || '').split('').reverse().join('');
}

function phraseHits_(haystack, phrase) {
  var folded = foldExtract_(haystack);
  var needle = foldExtract_(phrase);
  if (!needle) return false;
  if (boundedHit_(folded, needle)) return true;
  var flat = folded.replace(/\s/g, '');
  var flatNeedle = needle.replace(/\s/g, '');
  if (flatNeedle && boundedHit_(flat, flatNeedle)) return true;
  if (!/[\u0590-\u05ff]/.test(needle)) return false;
  return boundedHit_(flat, reverseExtract_(flatNeedle));
}

function boundedHit_(haystack, needle) {
  var at = haystack.indexOf(needle);
  while (at >= 0) {
    var before = at > 0 ? haystack.charAt(at - 1) : '';
    var latin = /[a-z]/.test(before) && /^[a-z]/.test(needle);
    if (!latin) return true;
    at = haystack.indexOf(needle, at + 1);
  }
  return false;
}

function extractLines_(text) {
  return normalizeExtractText(text)
    .split('\n')
    .map(function (line) {
      return line.trim();
    })
    .filter(function (line) {
      return line.length > 0;
    });
}

function typedPhrases_(lines) {
  return (lines || [])
    .map(function (line) {
      var parts = String(line).split('|');
      return {
        type: String(parts[0] || '').trim(),
        phrase: parts.slice(1).join('|').trim()
      };
    })
    .filter(function (item) {
      return item.type && item.phrase;
    })
    .sort(function (a, b) {
      return squashExtract_(b.phrase).length - squashExtract_(a.phrase).length;
    });
}

function docTypePhrases_(config) {
  var phrases = typedPhrases_((config || {}).keywords_doc_type);
  var hasPlain = false;
  var i;
  for (i = 0; i < phrases.length; i++) {
    if (phrases[i].type === 'tax_invoice' && squashExtract_(phrases[i].phrase) === squashExtract_('חשבונית')) {
      hasPlain = true;
    }
  }
  if (!hasPlain) phrases.push({ type: 'tax_invoice', phrase: 'חשבונית' });
  phrases.sort(function (a, b) {
    return squashExtract_(b.phrase).length - squashExtract_(a.phrase).length;
  });
  return phrases;
}

/** A title line starts with the type phrase. "סיכום חשבונית" counts. "עבור חשבונית" does not. */
function titleTypeOnLine_(line, phrases) {
  var folded = squashExtract_(line);
  var stripped = folded.replace(/^סיכום/, '');
  var i;
  for (i = 0; i < phrases.length; i++) {
    var phrase = squashExtract_(phrases[i].phrase);
    if (!phrase) continue;
    if (stripped.indexOf(phrase) === 0 || folded.indexOf(phrase) === 0) {
      return { value: phrases[i].type, keyword: phrases[i].phrase, line: line };
    }
  }
  return null;
}

/**
 * Plain English "Invoice" counts only as a title: a line that starts with it
 * ("Invoice #10482", "Invoice reference: …"), or the first line or a company
 * line that ends with it ("Acme LLC Invoice"). "We will send the invoice" does not.
 */
function englishInvoiceTitle_(lines) {
  var list = lines || [];
  for (var i = 0; i < list.length; i++) {
    var line = normalizeExtractText(list[i]);
    var starts = /^invoice\b/i.test(line);
    var ends = /\sinvoice$/i.test(line) && (i === 0 || businessNameLine_(line));
    if (starts || ends) return { value: 'tax_invoice', keyword: 'Invoice', line: list[i] };
  }
  return null;
}

function findDocTypeHit_(text, config) {
  var phrases = docTypePhrases_(config);
  var lines = extractLines_(text);
  var i;
  for (i = 0; i < lines.length; i++) {
    var title = titleTypeOnLine_(lines[i], phrases);
    if (title) return title;
  }
  var english = englishInvoiceTitle_(lines);
  if (english) return english;
  var n;
  for (i = 0; i < phrases.length; i++) {
    if (!phraseHits_(text, phrases[i].phrase)) continue;
    var line = '';
    for (n = 0; n < lines.length; n++) {
      if (phraseHits_(lines[n], phrases[i].phrase)) {
        line = lines[n];
        break;
      }
    }
    return { value: phrases[i].type, keyword: phrases[i].phrase, line: line };
  }
  return { value: null, keyword: '', line: '' };
}

function findDocType_(text, config) {
  return findDocTypeHit_(text, config).value;
}

var ENGLISH_MONTH_ =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
var ENGLISH_MDY_ = '\\b' + ENGLISH_MONTH_ + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b';
var ENGLISH_DMY_ = '\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+' + ENGLISH_MONTH_ + ',?\\s+(\\d{4})\\b';
var ENGLISH_MONTHS_ = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function pad2_(value) {
  return (Number(value) < 10 ? '0' : '') + Number(value);
}

var HEBREW_MONTHS_ = ['ינו', 'פבר', 'מרץ', 'אפר', 'מאי', 'יונ', 'יול', 'אוג', 'ספט', 'אוק', 'נוב', 'דצמ'];
var HEBREW_DATE_ = "(\\d{1,2})\\s+ב?-?((?:ינו|פבר|אפר|אוג|ספט|אוק|נוב|דצמ)[\\u05d0-\\u05ea]*|מרץ|מאי|יוני|יולי)['.]?,?\\s+(\\d{4})(?!\\d)";

/** Every "30 בנובמבר 2026" / "30 בנוב' 2026" on the line → [{index, token: "30/11/2026"}]. */
function hebrewDates_(line) {
  var found = [];
  var pattern = new RegExp(HEBREW_DATE_, 'g');
  var text = String(line || '').replace(/[׳’]/g, "'");
  var hit;
  while ((hit = pattern.exec(text))) {
    var month = HEBREW_MONTHS_.indexOf(hit[2].slice(0, 3)) + 1;
    var day = Number(hit[1]);
    if (month && day >= 1 && day <= 31) found.push({ index: hit.index, token: pad2_(day) + '/' + pad2_(month) + '/' + hit[3] });
  }
  return found;
}

/** "Nov 02, 2026" or "2 November 2026" → {index, token: "02/11/2026"}. */
function englishDate_(line) {
  var text = String(line || '');
  var best = null;
  var mdy = new RegExp(ENGLISH_MDY_, 'i').exec(text);
  if (mdy) best = { index: mdy.index, month: mdy[1], day: mdy[2], year: mdy[3] };
  var dmy = new RegExp(ENGLISH_DMY_, 'i').exec(text);
  if (dmy && (!best || dmy.index < best.index)) best = { index: dmy.index, month: dmy[2], day: dmy[1], year: dmy[3] };
  if (!best) return null;
  var month = ENGLISH_MONTHS_.indexOf(best.month.toLowerCase().slice(0, 3)) + 1;
  var day = Number(best.day);
  if (!month || day < 1 || day > 31) return null;
  return { index: best.index, token: pad2_(day) + '/' + pad2_(month) + '/' + best.year };
}

/** Every date on the line, in order. "Renews Dec 02, 2026 … period Nov 02, 2026" gives both. */
function dateTokens_(line) {
  var found = [];
  var text = String(line || '');
  var numeric = /(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/g;
  var match;
  while ((match = numeric.exec(text))) found.push({ index: match.index, token: match[1] });
  [ENGLISH_MDY_, ENGLISH_DMY_].forEach(function (source) {
    var pattern = new RegExp(source, 'gi');
    var hit;
    while ((hit = pattern.exec(text))) {
      var english = englishDate_(hit[0]);
      if (english) found.push({ index: hit.index, token: english.token });
    }
  });
  found = found.concat(hebrewDates_(text));
  found.sort(function (a, b) {
    return a.index - b.index;
  });
  return found.map(function (item) {
    return item.token;
  });
}

function dateToken_(line) {
  var match = /(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/.exec(line || '');
  var english = englishDate_(line);
  var hebrew = hebrewDates_(line)[0];
  if (hebrew && (!match || hebrew.index < match.index)) return hebrew.token;
  if (english && (!match || english.index < match.index)) return english.token;
  return match ? match[1] : '';
}

function dateParts_(token) {
  var iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(token || '');
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  var local = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(token || '');
  if (!local) return null;
  var year = local[3].length === 2 ? 2000 + Number(local[3]) : Number(local[3]);
  return { year: year, month: Number(local[2]), day: Number(local[1]) };
}

function inCollectMonth_(token, month) {
  var parts = dateParts_(token);
  if (!parts || !/^\d{4}-\d{2}$/.test(month || '')) return false;
  return parts.year === Number(month.slice(0, 4)) && parts.month === Number(month.slice(5, 7));
}

/**
 * How many months `value` (a cell's Date or a written date) is before
 * `month`: 0 the same month, 1 the one before, negative later. Null when
 * either is not known.
 */
function monthsBefore_(value, month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return null;
  var parts = Object.prototype.toString.call(value) === '[object Date]'
    ? isNaN(value.getTime()) ? null : { year: value.getFullYear(), month: value.getMonth() + 1 }
    : dateParts_(String(value == null ? '' : value).trim());
  if (!parts) return null;
  return (Number(month.slice(0, 4)) - parts.year) * 12 + Number(month.slice(5, 7)) - parts.month;
}

/** Dated in the month or the one before: a bill for October arrives in November. */
function nearCollectMonth_(value, month) {
  var before = monthsBefore_(value, month);
  return before === 0 || before === 1;
}

function stripDates_(line) {
  return String(line || '')
    .replace(new RegExp(ENGLISH_MDY_, 'gi'), ' ')
    .replace(new RegExp(ENGLISH_DMY_, 'gi'), ' ')
    .replace(new RegExp(HEBREW_DATE_, 'g'), ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/g, ' ');
}

function parseAmounts_(line) {
  var cleaned = stripDates_(line).replace(/\d+(?:\.\d+)?\s*%/g, ' ');
  var detailed = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?-?|-?\d+\.\d+-?/g;
  var found = collectAmounts_(cleaned, detailed);
  if (!found.length) found = collectAmounts_(cleaned, PLAIN_NUMBER_);
  if (!found.length) return null;
  var best = found[0];
  for (var i = 1; i < found.length; i++) {
    if (Math.abs(found[i]) > Math.abs(best)) best = found[i];
  }
  return best;
}

function listAmounts_(slice) {
  var cleaned = stripDates_(slice).replace(/\d+(?:\.\d+)?\s*%/g, ' ');
  var detailed = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?-?|-?\d+\.\d+-?/g;
  var found = collectAmounts_(cleaned, detailed);
  if (!found.length) found = collectAmounts_(cleaned, PLAIN_NUMBER_);
  return found;
}

/** A whole number with no separators: an amount only up to 6 digits. */
var PLAIN_NUMBER_ = /-?\d+-?/g;
var PLAIN_AMOUNT_DIGITS_ = 6;

/**
 * A number that is only a piece of an id or a code is not an amount:
 * 516963246 (a company id), SO26010252 (an order), IL516963246. A plain
 * number touching a letter or a longer run of digits is skipped, and so is
 * any number that starts in the middle of a digit run.
 */
function partOfLongerToken_(line, start, end, plain) {
  var before = start > 0 ? line.charAt(start - 1) : '';
  var after = end < line.length ? line.charAt(end) : '';
  if (/\d/.test(before)) return true;
  if (!plain) return false;
  return /[A-Za-z]/.test(before) || /[A-Za-z\d]/.test(after);
}

function collectAmounts_(line, pattern) {
  var found = [];
  var match;
  pattern.lastIndex = 0;
  while ((match = pattern.exec(line))) {
    var token = match[0];
    var plain = !/[.,]/.test(token);
    var start = match.index + (token.charAt(0) === '-' ? 1 : 0);
    var end = match.index + token.length - (token.length > 1 && token.charAt(token.length - 1) === '-' ? 1 : 0);
    if (partOfLongerToken_(line, start, end, plain)) continue;
    if (plain && token.replace(/[^\d]/g, '').length > PLAIN_AMOUNT_DIGITS_) continue;
    var negative = token.charAt(0) === '-' || token.charAt(token.length - 1) === '-';
    var digits = token.replace(/[^\d]/g, '');
    if (digits.length >= 9 && token.indexOf('.') < 0) continue;
    var amount = Number(digits) / (token.indexOf('.') >= 0 ? Math.pow(10, digits.length - token.replace(/[^\d.]/g, '').indexOf('.')) : 1);
    if (token.indexOf('.') >= 0) {
      amount = Number(token.replace(/-/g, '').replace(/,/g, ''));
    } else {
      amount = Number(digits);
    }
    if (!isFinite(amount)) continue;
    found.push(Math.round((negative ? -amount : amount) * 100) / 100);
  }
  return found;
}

function firstKeywordLine_(lines, keywords, skipKeywords) {
  var list = keywords || [];
  var skip = skipKeywords || [];
  for (var k = 0; k < list.length; k++) {
    for (var i = 0; i < lines.length; i++) {
      if (!phraseHits_(lines[i], list[k])) continue;
      var blocked = false;
      for (var s = 0; s < skip.length; s++) {
        if (squashExtract_(skip[s]) !== squashExtract_(list[k]) && phraseHits_(lines[i], skip[s])) {
          blocked = true;
        }
      }
      if (!blocked) return i;
    }
  }
  return -1;
}

function keywordTail_(line, phrase, skipKeywords) {
  var text = normalizeExtractText(line);
  var needle = normalizeExtractText(phrase);
  if (!needle) return null;
  var from = 0;
  while (from < text.length) {
    var at = text.indexOf(needle, from);
    if (at < 0) return null;
    var inside = false;
    var skips = skipKeywords || [];
    var s;
    for (s = 0; s < skips.length; s++) {
      var skip = normalizeExtractText(skips[s]);
      if (!skip || skip === needle) continue;
      var skipAt = text.lastIndexOf(skip, at);
      if (skipAt >= 0 && at >= skipAt && at + needle.length <= skipAt + skip.length) inside = true;
    }
    if (!inside) return text.slice(at + needle.length);
    from = at + Math.max(needle.length, 1);
  }
  return null;
}

function amountHit_(lines, keywords, skipKeywords) {
  var list = keywords || [];
  var skip = skipKeywords || [];
  var k;
  var i;
  for (k = 0; k < list.length; k++) {
    for (i = 0; i < lines.length; i++) {
      if (!phraseHits_(lines[i], list[k])) continue;
      var tail = keywordTail_(lines[i], list[k], skip);
      var amount = tail != null ? parseAmounts_(tail) : null;
      if (tail != null && amount == null) {
        var text = normalizeExtractText(lines[i]);
        var needle = normalizeExtractText(list[k]);
        var at = text.indexOf(needle);
        if (at > 0) amount = parseAmounts_(text.slice(0, at));
      }
      if (tail == null) {
        var sharesSkip = false;
        var s;
        for (s = 0; s < skip.length; s++) {
          if (squashExtract_(skip[s]) !== squashExtract_(list[k]) && phraseHits_(lines[i], skip[s])) sharesSkip = true;
        }
        if (sharesSkip) continue;
        amount = parseAmounts_(lines[i]);
        if (amount == null && i + 1 < lines.length) {
          amount = parseAmounts_(lines[i + 1]);
          if (amount != null) return { value: amount, keyword: list[k], line: lines[i + 1] };
        }
      }
      if (amount != null) return { value: amount, keyword: list[k], line: lines[i] };
    }
  }
  return { value: null, keyword: '', line: '' };
}

function amountForKeywords_(lines, keywords, skipKeywords) {
  return amountHit_(lines, keywords, skipKeywords).value;
}

/**
 * "<amount> מע\"מ ... <amount> סה\"כ לתשלום <amount>" on one line or across
 * adjacent lines. Used only when before + vat is about the total.
 */
function sameLineMoney_(text, tolerance) {
  var flat = normalizeExtractText(text).replace(/\n+/g, ' ');
  var vatWord = 'מע"מ';
  var totalWord = 'סה"כ לתשלום';
  var from = 0;
  while (from < flat.length) {
    var vatAt = flat.indexOf(vatWord, from);
    if (vatAt < 0) return null;
    var beforeWord = flat.slice(Math.max(0, vatAt - 8), vatAt);
    if (/לפני\s*$/.test(beforeWord) || /כולל\s*$/.test(beforeWord)) {
      from = vatAt + vatWord.length;
      continue;
    }
    var totalAt = flat.indexOf(totalWord, vatAt + vatWord.length);
    if (totalAt < 0) return null;
    var beforeAmounts = listAmounts_(flat.slice(0, vatAt));
    var vatAmounts = listAmounts_(flat.slice(vatAt + vatWord.length, totalAt));
    var totalAmounts = listAmounts_(flat.slice(totalAt + totalWord.length));
    var before = beforeAmounts.length ? beforeAmounts[beforeAmounts.length - 1] : null;
    var vat = vatAmounts.length ? vatAmounts[0] : null;
    var total = totalAmounts.length ? totalAmounts[0] : null;
    if (before != null && vat != null && total != null && moneyClose_(before + vat, total, tolerance)) {
      var line = flat.slice(Math.max(0, vatAt - 40), Math.min(flat.length, totalAt + totalWord.length + 24)).trim();
      return {
        before: { value: before, keyword: 'same line', line: line },
        vat: { value: vat, keyword: 'same line', line: line },
        total: { value: total, keyword: 'same line', line: line }
      };
    }
    from = vatAt + vatWord.length;
  }
  return null;
}

function collectIdNumbers_(lines, config) {
  var ids = [];
  function add(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.length >= 8 && ids.indexOf(digits) < 0) ids.push(digits);
  }
  add(config && config.company_id);
  var list = lines || [];
  for (var i = 0; i < list.length; i++) {
    var found = String(list[i] || '').match(/\d{8,}/g) || [];
    for (var n = 0; n < found.length; n++) add(found[n]);
  }
  return ids;
}

function idFragment_(token, ids) {
  if (!/^\d+$/.test(token)) return false;
  var list = ids || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] === token || list[i].indexOf(token) >= 0) return true;
  }
  return false;
}

function withoutMoney_(line) {
  return String(line || '')
    .replace(/-?\d{1,3}(?:,\d{3})+(?:\.\d+)?/g, ' ')
    .replace(/-?\d+\.\d+/g, ' ');
}

/** Q-17, INV-44190, A7E7515791. Amounts and 9-digit ids do not match. */
function letterDocToken_(line) {
  var cleaned = withoutMoney_(stripDates_(line)).replace(/[–—−‐‑]/g, '-');
  var forward = /(?:^|[^A-Za-z0-9])([A-Z]+-?\d[A-Z0-9]*(?:-\d+)*)(?![A-Za-z0-9])/i.exec(cleaned);
  if (forward) return forward[1];
  var reversed = /(?:^|[^A-Za-z0-9])-?(\d+)-?([A-Z]+)(?![A-Za-z0-9])/i.exec(cleaned);
  if (reversed) return reversed[2].toUpperCase() + '-' + reversed[1];
  return null;
}

function numericDocToken_(line, ids) {
  var withoutDates = withoutMoney_(stripDates_(line));
  var grouped = /(?:^|[^\d-])(\d{3,}(?:-\d{3,})+)(?![\d-])/.exec(withoutDates);
  if (grouped) return grouped[1];
  var match;
  var pattern = /(?:^|[^\d])(\d{3,8})(?!\d)/g;
  while ((match = pattern.exec(withoutDates))) {
    if (idFragment_(match[1], ids)) continue;
    return match[1];
  }
  return null;
}

function quoteDocLabel_(keyword) {
  var flat = squashExtract_(keyword);
  return flat === squashExtract_('הצעת מחיר') || flat === squashExtract_('quote') || flat === squashExtract_('מספר');
}

function emptyHit_() {
  return { value: null, keyword: '', line: '' };
}

/** The number written right after a label on the same line, e.g. "… Receipt number 1111-2222-3333". */
function numberAfterLabel_(lines, labels, ids) {
  var list = lines || [];
  for (var k = 0; k < labels.length; k++) {
    var label = normalizeExtractText(labels[k]).toLowerCase();
    for (var i = 0; i < list.length; i++) {
      var text = normalizeExtractText(list[i]);
      var at = text.toLowerCase().indexOf(label);
      if (at < 0) continue;
      var tail = text.slice(at + label.length).replace(/^[\s:#.]+/, '');
      var token = letterDocToken_(tail) || numericDocToken_(tail, ids);
      if (token) return { value: token, keyword: labels[k], line: list[i] };
    }
  }
  return null;
}

function findDocNumberHit_(lines, config, docType) {
  // A receipt is numbered by its receipt number, not the invoice it pays.
  if (docType === 'receipt') {
    var own = numberAfterLabel_(lines, ['Receipt number', 'Receipt #', 'מספר קבלה', 'קבלה מספר'], collectIdNumbers_(lines, config));
    if (own) return own;
  }
  var near = docNumberNearTitle_(lines, config) || numberOnTitle_(lines, collectIdNumbers_([], config));
  if (near) return near;
  var keywords = (config.keywords_doc_number || []).slice();
  keywords.push('קבלה מספר');
  keywords.push("מס' מסמך");
  keywords.push('Invoice reference');
  keywords.push('Invoice number');
  keywords.push('Receipt number');
  keywords.push('הצעת מחיר');
  keywords.push('Quote');
  keywords.push('מספר');
  var skip = config.keywords_allocation || [];
  var ids = collectIdNumbers_(lines, config);
  var k;
  var i;
  for (k = 0; k < keywords.length; k++) {
    for (i = 0; i < lines.length; i++) {
      if (!phraseHits_(lines[i], keywords[k])) continue;
      var blocked = false;
      var s;
      for (s = 0; s < skip.length; s++) {
        if (squashExtract_(skip[s]) !== squashExtract_(keywords[k]) && phraseHits_(lines[i], skip[s])) blocked = true;
      }
      if (blocked) continue;
      if (quoteDocLabel_(keywords[k])) {
        var after;
        for (after = i; after < lines.length; after++) {
          var quoted = letterDocToken_(lines[after]);
          if (quoted) return { value: quoted, keyword: keywords[k], line: lines[after] };
        }
        continue;
      }
      var letterLine = lines[i];
      var letter = letterDocToken_(lines[i]);
      if (!letter && i + 1 < lines.length) {
        letter = letterDocToken_(lines[i + 1]);
        letterLine = lines[i + 1];
      }
      if (letter) return { value: letter, keyword: keywords[k], line: letterLine };
      var numberLine = lines[i];
      var numeric = numericDocToken_(lines[i], ids);
      if (!numeric && i + 1 < lines.length) {
        numeric = numericDocToken_(lines[i + 1], ids);
        numberLine = lines[i + 1];
      }
      if (numeric) return { value: numeric, keyword: keywords[k], line: numberLine };
    }
  }
  return emptyHit_();
}

function findDocNumber_(lines, config) {
  return findDocNumberHit_(lines, config).value;
}

/**
 * The number on the title itself: "חשבונית מס 20417 מקור", "חשבונית מס/קבלה
 * מספר 552", and a line whose words came in reverse order, "26/000417:
 * מספר מס חשבונית".
 */
function numberOnTitle_(lines, ids) {
  var forward = /^(?:סיכום\s+)?(?:חשבונית\s+(?:מס\s*\/?\s*קבלה|מס|זיכוי)\s*(?:מספר)?|קבלה\s+מספר)\s*[:#.]?\s*(\d{2,4}\/\d{3,8}|\d{3,8})(?![\d.,\/-])/;
  var backward = /(?:^|[^\d.,\/-])(\d{2,4}\/\d{3,8}|\d{3,8})\s*:?\s*מספר\s+(?:קבלה\s*\/?\s*)?מס\s+חשבונית/;
  for (var i = 0; i < lines.length; i++) {
    var found = forward.exec(lines[i]) || backward.exec(lines[i]);
    // 11/2026 on a title is the month it is for.
    if (found && ids.indexOf(found[1]) < 0 && !/^\d{2}\/20\d{2}$/.test(found[1])) return { value: found[1], keyword: 'title', line: lines[i] };
  }
  return null;
}

var INVOICE_NUMBER_ = '(\\d{2,4}\\/\\d{3,8}|\\d{3,8})(?![\\d.,\\/-])';
var INVOICE_TITLE_START_ = '^(?:העתק\\s+|מקור\\s+)?חשבונית\\s+מס(?:\\s*\\/?\\s*קבלה)?(?![\\u05d0-\\u05ea])';
var INVOICE_NUMBER_LABEL_ = "(?:מספר|מס['׳]?|no\\.?|number|#)";

/**
 * The different tax invoice numbers printed as titles in one document text:
 * "חשבונית מס 20417", "01/000417 : מספר מס חשבונית", "Invoice number A-12",
 * or a title with the number on one of the next two lines. More than one
 * means several invoices in one file. The same number on a copy or on the
 * next page counts once. A receipt that lists the invoices it pays, a table
 * line with an amount, and a credit note's own number do not count. Pure.
 * @param {string} text
 * @param {Object} config
 * @return {string[]}
 */
function invoiceNumbersIn(text, config) {
  var lines = extractLines_(text);
  if (findDocType_(text, config || {}) === 'receipt') return [];
  var ids = collectIdNumbers_([], config);
  var onTitle = new RegExp(INVOICE_TITLE_START_ + '\\s*' + INVOICE_NUMBER_LABEL_ + '?\\s*[:#.]?\\s*' + INVOICE_NUMBER_, 'i');
  var backward = new RegExp('(?:^|[^\\d.,\\/-])' + INVOICE_NUMBER_ + '\\s*:?\\s*מספר\\s+(?:קבלה\\s*\\/?\\s*)?מס\\s+חשבונית');
  var english = /^(?:tax\s+)?invoice\s*(?:number|no\.?|#)\s*[:#.]?\s*([A-Z0-9][A-Z0-9\/-]*\d[A-Z0-9\/-]*)(?![A-Z0-9.,])/i;
  var title = new RegExp(INVOICE_TITLE_START_);
  var below = new RegExp('^' + INVOICE_NUMBER_LABEL_ + '\\s*(?:חשבונית\\s*)?[:#.]?\\s*' + INVOICE_NUMBER_, 'i');
  var bare = /^:?\s*(\d{2}\/\d{4,8})(?![\d.,\/-])/;
  var found = [];
  var seen = {};
  function add(match) {
    if (!match || ids.indexOf(match[1]) >= 0 || /^\d{2}\/20\d{2}$/.test(match[1])) return false;
    // 01/001643 and 1643 are one number.
    var key = match[1].toUpperCase().replace(/^\d+\//, '').replace(/^0+(?=\d)/, '');
    if (!seen[key]) found.push(match[1]);
    seen[key] = true;
    return true;
  }
  for (var i = 0; i < lines.length; i++) {
    if (/\d{1,3}(?:,\d{3})+|\d\.\d{2}(?!\d)/.test(stripDates_(lines[i]))) continue;
    if (add(onTitle.exec(lines[i]) || backward.exec(lines[i]) || english.exec(lines[i]))) continue;
    if (!title.test(lines[i])) continue;
    for (var j = i + 1; j < lines.length && j <= i + 2; j++) {
      if (title.test(lines[j]) || add(below.exec(lines[j]) || bare.exec(lines[j]))) break;
    }
  }
  return found;
}

/** INV-1001 / REC-2001, including RTL-reversed -2001REC and -1001INV, next to the title. */
function docNumberNearTitle_(lines, config) {
  var phrases = docTypePhrases_(config);
  var list = lines || [];
  var i;
  var j;
  for (i = 0; i < list.length; i++) {
    if (!titleTypeOnLine_(list[i], phrases)) continue;
    var end = Math.min(list.length, i + 3);
    for (j = i; j < end; j++) {
      var token = letterDocToken_(list[j]);
      if (!token) continue;
      return { value: token, keyword: 'near title', line: list[j] };
    }
  }
  return null;
}

/**
 * "Renews on Dec 02, 2026 … Invoice date Nov 02, 2026" → the date after the
 * label. Null when the label is not found as written (e.g. reversed Hebrew)
 * or no date follows it; the caller then takes the first date on the line.
 */
function dateAfterLabel_(line, keyword) {
  var text = normalizeExtractText(line);
  var label = normalizeExtractText(keyword).toLowerCase();
  if (!label) return null;
  var at = text.toLowerCase().indexOf(label);
  if (at < 0) return null;
  return dateToken_(text.slice(at + label.length)) || null;
}

function findDateHit_(lines, config) {
  var keywords = (config.keywords_date || []).slice().sort(function (a, b) {
    return squashExtract_(b).length - squashExtract_(a).length;
  });
  var index = firstKeywordLine_(lines, keywords, []);
  if (index >= 0) {
    var line = lines[index];
    var keyword = '';
    var k;
    for (k = 0; k < keywords.length; k++) {
      if (phraseHits_(lines[index], keywords[k])) {
        keyword = keywords[k];
        break;
      }
    }
    var token = dateAfterLabel_(lines[index], keyword) || dateToken_(lines[index]);
    if (!token && index + 1 < lines.length) {
      token = dateToken_(lines[index + 1]);
      line = lines[index + 1];
    }
    if (token) return { value: token, keyword: keyword, line: line };
  }
  for (var i = 0; i < lines.length; i++) {
    var tokens = dateTokens_(lines[i]);
    for (var t = 0; t < tokens.length; t++) {
      if (inCollectMonth_(tokens[t], config.month)) {
        return { value: tokens[t], keyword: 'month fallback', line: lines[i] };
      }
    }
  }
  return emptyHit_();
}

function findDate_(lines, config) {
  return findDateHit_(lines, config).value;
}

function findVendorIdHit_(lines, config) {
  var company = String(config.company_id || '').replace(/\D/g, '');
  var keywords = config.keywords_vendor_id || [];
  for (var i = 0; i < lines.length; i++) {
    var keyword = '';
    var k;
    for (k = 0; k < keywords.length; k++) {
      if (phraseHits_(lines[i], keywords[k])) {
        keyword = keywords[k];
        break;
      }
    }
    if (!keyword) continue;
    var ids = lines[i].match(/\d{9}/g) || [];
    for (var n = 0; n < ids.length; n++) {
      if (ids[n] !== company) return { value: ids[n], keyword: keyword, line: lines[i] };
    }
  }
  return emptyHit_();
}

function findVendorId_(lines, config) {
  return findVendorIdHit_(lines, config).value;
}

function findAllocationHit_(lines, config) {
  var keywords = config.keywords_allocation || [];
  var index = firstKeywordLine_(lines, keywords, []);
  if (index < 0) return emptyHit_();
  var match = lines[index].match(/\d{10,}/);
  var keyword = '';
  var k;
  for (k = 0; k < keywords.length; k++) {
    if (phraseHits_(lines[index], keywords[k])) {
      keyword = keywords[k];
      break;
    }
  }
  if (!match) return { value: null, keyword: keyword, line: lines[index] };
  return { value: match[0], keyword: keyword, line: lines[index] };
}

function findAllocation_(lines, config) {
  return findAllocationHit_(lines, config).value;
}

function docTypeLine_(line, phrases) {
  var folded = squashExtract_(line);
  for (var i = 0; i < phrases.length; i++) {
    var phrase = squashExtract_(phrases[i].phrase);
    if (!phrase || folded.indexOf(phrase) < 0) continue;
    var rest = folded.split(phrase).join('').replace(/[\d:.\-/%]/g, '');
    if (!rest) return true;
  }
  return false;
}

function compactCompany_(text) {
  return foldExtract_(text).replace(/["']/g, '').replace(/\s+/g, '');
}

function ownCompanyLine_(line, config) {
  var names = String((config && config.company_name) || '').split(/\n/);
  var flat = compactCompany_(line);
  if (!flat) return false;
  for (var i = 0; i < names.length; i++) {
    var name = compactCompany_(names[i]);
    if (name && flat === name) return true;
  }
  return false;
}

function businessNameLine_(line) {
  var flat = compactCompany_(line);
  if (flat.indexOf('בעמ') >= 0) return true;
  return /\b(ltd|inc|llc|gmbh|corp|corporation|limited|pbc|llp|plc)\b\.?/i.test(line);
}

function buyerMarkerLine_(line) {
  return phraseHits_(line, 'לכבוד') || phraseHits_(line, 'bill to') || phraseHits_(line, 'customer');
}

function noiseNameLine_(line) {
  var flat = squashExtract_(line);
  var noise = ['מקור', 'העתק', 'נאמן למקור', 'original', 'copy'];
  for (var i = 0; i < noise.length; i++) {
    if (flat === squashExtract_(noise[i])) return true;
  }
  return false;
}

function headerNoiseLine_(line) {
  if (noiseNameLine_(line)) return true;
  var flat = squashExtract_(line);
  var bits = ['מסמךדוגמה', 'נתוניםפיקטיביים', 'מסמךבדיקה', 'מסמךפיקטיבי', 'ללאתוקף'];
  var i;
  for (i = 0; i < bits.length; i++) {
    if (flat.indexOf(bits[i]) >= 0) return true;
  }
  if (/^עמוד\d+מתוך\d+$/.test(flat)) return true;
  if (/^page\d+of\d+$/.test(flat)) return true;
  return false;
}

function labeledAsideLine_(line) {
  return /^(שירות|לקוח|תיאור|תאריך|סכום|עמוד|שער|פרטי|אמצעי|יתרה|סטטוס|פירוט|התקבל|עבור|סיכום)(?:\s|:|$)/.test(
    normalizeExtractText(line)
  );
}

/** "Acme LLC Invoice" → "Acme LLC". A document word at the end is not part of the name. */
function vendorFromLine_(line, phrases) {
  var name = normalizeExtractText(line)
    .replace(/^(ספק|supplier)\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  var list = (phrases || []).concat([
    { type: 'tax_invoice', phrase: 'invoice' },
    { type: 'receipt', phrase: 'receipt' }
  ]);
  for (var i = 0; i < list.length; i++) {
    if (list[i].type === 'not_invoice') continue;
    var phrase = normalizeExtractText(list[i].phrase).replace(/\s+/g, ' ');
    if (!phrase || name.length <= phrase.length) continue;
    var tail = name.slice(name.length - phrase.length);
    var head = name.slice(0, name.length - phrase.length);
    if (tail.toLowerCase() !== phrase.toLowerCase() || !/\s$/.test(head)) continue;
    var rest = head.replace(/[\s\-–—:|•]+$/, '').trim();
    if (rest) return rest;
  }
  return name;
}

function nameLikeLine_(line, phrases, idKeywords) {
  if (line.indexOf('@') >= 0) return false;
  if (dateToken_(line)) return false;
  if (docTypeLine_(line, phrases)) return false;
  if ((idKeywords || []).some(function (keyword) { return phraseHits_(line, keyword); })) return false;
  if (noiseNameLine_(line)) return false;
  if (!/[A-Za-z\u0590-\u05FF]/.test(line)) return false;
  return true;
}

function vendorCandidateLine_(line, phrases, idKeywords, settings) {
  if (headerNoiseLine_(line) || labeledAsideLine_(line)) return false;
  if (/^(tax\s+)?(invoice|receipt)\b[\s\d#:.\-]*$/i.test(normalizeExtractText(line))) return false;
  if (titleTypeOnLine_(line, phrases) || letterDocToken_(line)) return false;
  if (!nameLikeLine_(line, phrases, idKeywords) || ownCompanyLine_(line, settings)) return false;
  if (!businessNameLine_(line) && listAmounts_(line).length) return false;
  return true;
}

function findVendorNameHit_(lines, config, senderName) {
  var settings = config || {};
  var phrases = docTypePhrases_(settings);
  var idKeywords = settings.keywords_vendor_id || [];
  var titleAt = -1;
  var buyerAt = lines.length;
  var i;
  for (i = 0; i < lines.length; i++) {
    if (titleAt < 0 && titleTypeOnLine_(lines[i], phrases)) titleAt = i;
    if (buyerMarkerLine_(lines[i])) {
      buyerAt = i;
      break;
    }
  }
  if (titleAt >= 0) {
    for (i = titleAt - 1; i >= 0; i--) {
      if (!vendorCandidateLine_(lines[i], phrases, idKeywords, settings)) continue;
      return { value: vendorFromLine_(lines[i], phrases), keyword: 'line before title', line: lines[i] };
    }
  }
  var after = titleAt >= 0 ? titleAt + 1 : 0;
  for (i = after; i < buyerAt; i++) {
    if (!vendorCandidateLine_(lines[i], phrases, idKeywords, settings)) continue;
    if (businessNameLine_(lines[i])) {
      return { value: vendorFromLine_(lines[i], phrases), keyword: 'business name', line: lines[i] };
    }
  }
  for (i = after; i < buyerAt; i++) {
    if (!vendorCandidateLine_(lines[i], phrases, idKeywords, settings)) continue;
    return { value: vendorFromLine_(lines[i], phrases), keyword: 'first name line', line: lines[i] };
  }
  var fallback = String(senderName || '').trim();
  if (!fallback) return emptyHit_();
  return { value: fallback, keyword: 'sender display name', line: '' };
}

function findVendorName_(lines, config, senderName) {
  return findVendorNameHit_(lines, config, senderName).value;
}

function findCurrencyHit_(text, totalLine, config) {
  var sample = String(totalLine || '') + '\n' + String(text || '');
  if (/\bUSD\b|US\$|\$/.test(sample)) return { value: 'USD', keyword: 'USD', line: totalLine || '' };
  if (/ש"ח|₪|\bILS\b|\bNIS\b/.test(sample)) return { value: 'ILS', keyword: 'ILS', line: totalLine || '' };
  return { value: (config && config.currency_default) || 'ILS', keyword: 'currency default', line: '' };
}

function findCurrency_(text, totalLine, config) {
  return findCurrencyHit_(text, totalLine, config).value;
}

/**
 * 1-based indexes of pages whose text contains a total, VAT, or document-number keyword.
 * @param {string[]} pageTexts
 * @param {Object} config
 * @return {number[]}
 */
function keywordPages(pageTexts, config) {
  var settings = config || {};
  var keywords = []
    .concat(settings.keywords_total || [])
    .concat(settings.keywords_vat || [])
    .concat(settings.keywords_doc_number || []);
  var hits = [];
  var pages = pageTexts || [];
  var i;
  var k;
  for (i = 0; i < pages.length; i++) {
    if (pages[i] == null || pages[i] === '') continue;
    var found = false;
    for (k = 0; k < keywords.length; k++) {
      if (phraseHits_(String(pages[i]), keywords[k])) {
        found = true;
        break;
      }
    }
    if (found) hits.push(i + 1);
  }
  return hits;
}

function idInText_(text, companyId) {
  var id = String(companyId || '').replace(/\D/g, '');
  if (id.length < 8) return false;
  var joined = String(text || '').replace(/(\d)[\s.\-]+(?=\d)/g, '$1');
  var at = joined.indexOf(id);
  while (at >= 0) {
    var before = at > 0 ? joined.charAt(at - 1) : '';
    var after = joined.charAt(at + id.length) || '';
    if (!/\d/.test(before) && !/\d/.test(after)) return true;
    at = joined.indexOf(id, at + 1);
  }
  return false;
}

function buyerNameHit_(text, config) {
  var settings = config || {};
  if (idInText_(text, settings.company_id)) {
    return { value: true, keyword: 'company_id', line: String(settings.company_id || '') };
  }
  var folded = compactCompany_(text);
  var names = String(settings.company_name || '').split(/\n/);
  for (var i = 0; i < names.length; i++) {
    var name = compactCompany_(names[i]);
    if (name && folded.indexOf(name) >= 0) {
      return { value: true, keyword: 'company_name', line: names[i] };
    }
  }
  return { value: false, keyword: '', line: '' };
}

function buyerNameOk_(text, config) {
  return buyerNameHit_(text, config).value;
}

function knownVendor_(email, whitelist) {
  var host = String(email || '').trim().toLowerCase();
  if (!host) return false;
  var domain = host.split('@')[1] || '';
  var list = whitelist || [];
  for (var i = 0; i < list.length; i++) {
    var item = String(list[i] || '').trim().toLowerCase();
    if (!item) continue;
    if (item === host || item === domain || host.endsWith('@' + item)) return true;
  }
  return false;
}

function expectedVatFromTotal_(total, rate) {
  if (total == null || total === '') return null;
  var ratio = Number(rate);
  if (!isFinite(ratio) || ratio < 0) ratio = 0.18;
  var amount = Math.abs(Number(total));
  if (!isFinite(amount)) return null;
  return Math.round((amount * ratio / (1 + ratio)) * 100) / 100;
}

function collectKeywordAmountHits_(lines, keywords, skipKeywords) {
  var found = [];
  var list = keywords || [];
  var skip = skipKeywords || [];
  var k;
  var i;
  for (k = 0; k < list.length; k++) {
    for (i = 0; i < lines.length; i++) {
      if (!phraseHits_(lines[i], list[k])) continue;
      var tail = keywordTail_(lines[i], list[k], skip);
      var amount = tail != null ? parseAmounts_(tail) : null;
      var used = lines[i];
      if (tail != null && amount == null) {
        var text = normalizeExtractText(lines[i]);
        var needle = normalizeExtractText(list[k]);
        var at = text.indexOf(needle);
        if (at > 0) amount = parseAmounts_(text.slice(0, at));
        if (amount == null && String(tail).trim() === '' && i + 1 < lines.length) {
          amount = parseAmounts_(lines[i + 1]);
          if (amount != null) used = lines[i + 1];
        }
      }
      if (tail == null) {
        var sharesSkip = false;
        var s;
        for (s = 0; s < skip.length; s++) {
          if (squashExtract_(skip[s]) !== squashExtract_(list[k]) && phraseHits_(lines[i], skip[s])) sharesSkip = true;
        }
        if (sharesSkip) continue;
        amount = parseAmounts_(lines[i]);
        if (amount == null && i + 1 < lines.length) {
          amount = parseAmounts_(lines[i + 1]);
          if (amount != null) used = lines[i + 1];
        }
      }
      if (amount != null) found.push({ value: amount, keyword: list[k], line: used });
    }
  }
  return found;
}

function collectKeywordAmounts_(lines, keywords, skipKeywords) {
  var hits = collectKeywordAmountHits_(lines, keywords, skipKeywords);
  var found = [];
  for (var i = 0; i < hits.length; i++) found.push(hits[i].value);
  return found;
}

function chooseVatHit_(hits, total, rate, tolerance) {
  var amounts = [];
  var i;
  for (i = 0; i < hits.length; i++) amounts.push(hits[i].value);
  var picked = pickVatAmount_(amounts, total, rate, tolerance);
  if (picked == null) return { value: null, keyword: '', line: '' };
  var tol = Number(tolerance);
  if (!isFinite(tol)) tol = 1;
  var usable = [];
  for (i = 0; i < hits.length; i++) {
    if (total != null && Math.abs(total) > tol && Math.abs(Math.abs(hits[i].value) - Math.abs(total)) <= tol) continue;
    usable.push(hits[i]);
  }
  if (!usable.length) return { value: null, keyword: '', line: '' };
  var expected = expectedVatFromTotal_(total, rate);
  if (expected == null) return usable[0];
  var best = usable[0];
  var gap = Math.abs(Math.abs(best.value) - expected);
  for (i = 1; i < usable.length; i++) {
    var next = Math.abs(Math.abs(usable[i].value) - expected);
    if (next < gap) {
      best = usable[i];
      gap = next;
    }
  }
  return best;
}

function pickVatAmount_(candidates, total, rate, tolerance) {
  var tol = Number(tolerance);
  if (!isFinite(tol)) tol = 1;
  var usable = [];
  var list = candidates || [];
  var i;
  for (i = 0; i < list.length; i++) {
    if (total != null && Math.abs(total) > tol && Math.abs(Math.abs(list[i]) - Math.abs(total)) <= tol) continue;
    usable.push(list[i]);
  }
  if (!usable.length) return null;
  var expected = expectedVatFromTotal_(total, rate);
  if (expected == null) return usable[0];
  var best = usable[0];
  var gap = Math.abs(Math.abs(best) - expected);
  for (i = 1; i < usable.length; i++) {
    var next = Math.abs(Math.abs(usable[i]) - expected);
    if (next < gap) {
      best = usable[i];
      gap = next;
    }
  }
  return best;
}

/**
 * Amounts that cannot belong to the total are left empty instead of kept:
 * VAT above the full-rate share of the total, or a before-VAT amount above
 * the total or below total / (1 + rate) (an 18 read from "מע\"מ 18").
 * The row then stays REVIEW for the missing breakdown.
 * @return {{before: Object, vat: Object}} hits
 */
function fitMoneyToTotal_(before, vat, total, rate, tolerance) {
  var out = { before: before, vat: vat };
  if (!total || total.value == null || total.value === '') return out;
  var tol = Number(tolerance);
  if (!isFinite(tol)) tol = 1;
  var whole = Math.abs(Number(total.value));
  if (!isFinite(whole) || whole <= tol) return out;
  var maxVat = expectedVatFromTotal_(whole, rate);
  if (vat && vat.value != null && maxVat != null && Math.abs(Number(vat.value)) > maxVat + tol) {
    out.vat = emptyHit_();
  }
  if (before && before.value != null && maxVat != null) {
    var amount = Math.abs(Number(before.value));
    if (amount > whole + tol || amount < whole - maxVat - tol) out.before = emptyHit_();
  }
  return out;
}

/** Amounts written as money (6,325.00 or 1138.50), not plain numbers. */
var MONEY_IN_TEXT_ = /\d{1,3}(?:,\d{3})+\.\d\d(?!\d)|\d+\.\d\d(?!\d)/g;

/**
 * Before VAT, VAT and total that add up at the VAT rate, anywhere in the
 * text: for an invoice whose labels and amounts sit in other columns or
 * lines. The largest total wins. Only money-shaped amounts count, so ids
 * and codes cannot make a match, and they must add up to the agora (VAT
 * within 5 agorot of the rate), so small numbers do not match by chance.
 * @return {{before: Object, vat: Object, total: Object}|null}
 */
function moneyTripleInText_(lines, rate) {
  var ratio = Number(rate);
  if (!isFinite(ratio) || ratio <= 0) ratio = 0.18;
  var vatTol = 0.05;
  var sumTol = 0.015;
  var found = [];
  for (var i = 0; i < lines.length && found.length < 80; i++) {
    var line = String(lines[i]);
    MONEY_IN_TEXT_.lastIndex = 0;
    var match;
    while ((match = MONEY_IN_TEXT_.exec(line))) {
      if (match.index > 0 && /\d/.test(line.charAt(match.index - 1))) continue;
      var value = Number(match[0].replace(/,/g, ''));
      if (value > 0) found.push({ value: value, line: line });
    }
  }
  var best = null;
  for (var a = 0; a < found.length; a++) {
    for (var v = 0; v < found.length; v++) {
      if (found[v].value >= found[a].value) continue;
      if (Math.abs(found[a].value * ratio - found[v].value) > vatTol) continue;
      for (var t = 0; t < found.length; t++) {
        if (Math.abs(found[a].value + found[v].value - found[t].value) > sumTol) continue;
        if (best && best.total.value >= found[t].value) continue;
        best = {
          before: { value: found[a].value, keyword: 'sum', line: found[a].line },
          vat: { value: found[v].value, keyword: 'sum', line: found[v].line },
          total: { value: found[t].value, keyword: 'sum', line: found[t].line }
        };
      }
    }
  }
  return best;
}

function vatCheckPasses_(before, vat, total, rate, tolerance) {
  if (vat == null || total == null) return false;
  var tol = Number(tolerance);
  if (!isFinite(tol)) tol = 1;
  if (Math.abs(total) > tol && Math.abs(Math.abs(vat) - Math.abs(total)) <= tol) return false;
  var expected = expectedVatFromTotal_(total, rate);
  if (expected == null || Math.abs(Math.abs(vat) - expected) > tol) return false;
  if (before == null) return true;
  return Math.abs(before + vat - total) <= tol;
}

/**
 * @param {string} text
 * @param {Object} config getConfig() shape
 * @param {{senderEmail?: string, senderName?: string}=} context
 * @return {Object}
 */
function evidenceRow_(field, hit) {
  var source = hit || emptyHit_();
  return {
    field: field,
    value: source.value == null ? '' : source.value,
    keyword: source.keyword || '',
    line: source.line || ''
  };
}

/**
 * Same fields as extractInvoice, plus the keyword and line behind each one.
 * @return {{fields: Object, evidence: Array<Object>}}
 */
function explainInvoice(text, config, context) {
  var settings = config || {};
  var meta = context || {};
  var lines = extractLines_(text);
  var sameLine = sameLineMoney_(text, settings.amount_tolerance);
  var before = sameLine ? sameLine.before : amountHit_(lines, settings.keywords_before_vat, []);
  var total = sameLine ? sameLine.total : amountHit_(lines, settings.keywords_total, settings.keywords_before_vat);
  var vatSkip = [].concat(settings.keywords_before_vat || [], settings.keywords_total || []);
  var vat = sameLine
    ? sameLine.vat
    : chooseVatHit_(
        collectKeywordAmountHits_(lines, settings.keywords_vat, vatSkip),
        total.value,
        settings.vat_rate,
        settings.amount_tolerance
      );
  var fitted = fitMoneyToTotal_(before, vat, total, settings.vat_rate, settings.amount_tolerance);
  before = fitted.before;
  vat = fitted.vat;
  if (
    !vatCheckPasses_(before.value, vat.value, total.value, settings.vat_rate, settings.amount_tolerance) &&
    hasInvoiceTitle_(text, settings)
  ) {
    // Labels and amounts in other columns: take three amounts that add up at
    // the rate, when the total found is missing or is one of them. Only on a
    // document titled as an invoice: a work account or a mail must not gain
    // a total and with it a place in the pack.
    var triple = moneyTripleInText_(lines, settings.vat_rate);
    var tol = Number(settings.amount_tolerance);
    if (!isFinite(tol)) tol = 1;
    if (
      triple &&
      (total.value == null ||
        Math.abs(total.value - triple.total.value) <= tol ||
        Math.abs(total.value - triple.before.value) <= tol)
    ) {
      before = triple.before;
      vat = triple.vat;
      total = triple.total;
    }
  }
  if (total.value == null && (hasInvoiceTitle_(text, settings) || numberOnTitle_(lines, []))) {
    total = looseTotalHit_(lines);
    if (total.value == null) total = zeroVatTotalHit_(text, lines);
  }
  var docType = findDocTypeHit_(text, settings);
  var docNumber = findDocNumberHit_(lines, settings, docType.value);
  var docDate = findDateHit_(lines, settings);
  var vendorId = findVendorIdHit_(lines, settings);
  var vendorName = findVendorNameHit_(lines, settings, meta.senderName);
  var currency = findCurrencyHit_(text, total.line, settings);
  var allocation = findAllocationHit_(lines, settings);
  var buyer = buyerNameHit_(text, settings);
  var fields = {
    vendor_name: vendorName.value,
    vendor_id: vendorId.value,
    doc_type: docType.value,
    doc_number: docNumber.value,
    doc_date: docDate.value,
    amount_before_vat: before.value,
    vat_amount: vat.value,
    total: total.value,
    currency: currency.value,
    allocation_number: allocation.value,
    buyer_name_ok: buyer.value
  };
  var score = 0;
  if (fields.total != null) score += 0.25;
  if (docDate.value && nearCollectMonth_(docDate.value, settings.month)) score += 0.2;
  if (fields.doc_number) score += 0.15;
  if (fields.vendor_id) score += 0.15;
  if (vatCheckPasses_(before.value, vat.value, total.value, settings.vat_rate, settings.amount_tolerance)) score += 0.15;
  if (knownVendor_(meta.senderEmail, settings.vendor_whitelist)) score += 0.1;
  fields.confidence = Math.round(score * 100) / 100;
  return {
    fields: fields,
    evidence: [
      evidenceRow_('vendor_name', vendorName),
      evidenceRow_('vendor_id', vendorId),
      evidenceRow_('doc_type', docType),
      evidenceRow_('doc_number', docNumber),
      evidenceRow_('doc_date', docDate),
      evidenceRow_('amount_before_vat', before),
      evidenceRow_('vat_amount', vat),
      evidenceRow_('total', total),
      evidenceRow_('currency', currency),
      evidenceRow_('allocation_number', allocation),
      evidenceRow_('buyer_name_ok', buyer),
      evidenceRow_('confidence', { value: fields.confidence, keyword: '', line: '' })
    ]
  };
}

/**
 * When no total label was found, on a document titled as an invoice: an
 * amount written with agorot on a line that says לתשלום or סכום כולל, in any
 * order. Only when every such line gives the same amount.
 */
function looseTotalHit_(lines) {
  var hit = emptyHit_();
  for (var i = 0; i < lines.length; i++) {
    if (!/לתשלום|סכום כולל/.test(lines[i]) || /לפני|ללא|יתרה|קודם/.test(lines[i])) continue;
    var money = stripDates_(lines[i]).match(/\d{1,3}(?:,\d{3})+\.\d{2}(?!\d)|\d+\.\d{2}(?!\d)/g) || [];
    if (!money.length) continue;
    var value = Number(money[0].replace(/,/g, ''));
    if (money.length > 1 || (hit.value != null && hit.value !== value)) return emptyHit_();
    hit = { value: value, keyword: 'לתשלום', line: lines[i] };
  }
  return hit;
}

/**
 * An invoice with 0% VAT whose amounts sit apart from their labels: the sum
 * before VAT equals the total, so the largest amount marked ₪ is the total.
 */
function zeroVatTotalHit_(text, lines) {
  if (!/סכום כולל/.test(text) || !/מע"מ\s*[()]?\s*0\s*%/.test(normalizeExtractText(text))) return emptyHit_();
  var hit = emptyHit_();
  for (var i = 0; i < lines.length; i++) {
    var marked = lines[i].match(/₪\s*\d[\d,]*\.\d{2}(?!\d)|\d[\d,]*\.\d{2}\s*₪/g) || [];
    for (var m = 0; m < marked.length; m++) {
      var value = Number(marked[m].replace(/[^\d.]/g, ''));
      if (hit.value == null || value > hit.value) hit = { value: value, keyword: 'סכום כולל', line: lines[i] };
    }
  }
  return hit;
}

/**
 * The amounts written with agorot in a document, largest first, for a person
 * to pick the total from on the review page. Pure.
 * @return {Array<number>}
 */
function amountChoices(text, limit) {
  var seen = {};
  var out = [];
  var money = stripDates_(normalizeExtractText(text)).match(/(?:^|[^\d.,])(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?![\d%]|\s*%|[.,]\d)/g) || [];
  for (var i = 0; i < money.length; i++) {
    var value = Number(money[i].replace(/[^\d.]/g, '').replace(/^\./, ''));
    if (!value || seen[value]) continue;
    seen[value] = true;
    out.push(value);
  }
  return out.sort(function (a, b) { return b - a; }).slice(0, limit || 6);
}

var FILL_FIELDS_ = ['vendor_id', 'doc_type', 'doc_number', 'doc_date', 'allocation_number'];

/**
 * Empty fields that today's rules can read from the saved text. A cell that
 * holds something is never replaced, and the status is not touched here, so
 * what a person decided or typed stays. Amounts are filled only when they
 * agree with a total already on the row; a date only inside the month (or the
 * one before, when the mail arrived in the month), so no row leaves the pack
 * by itself. Pure.
 * @param {Array<Object>} rows
 * @param {Object} settings with the month
 * @param {function(Object): (string|null)} textOf
 * @param {function(Object): boolean} wanted
 * @return {Array<{source: string, fields: Object}>}
 */
function fillEmptyFields(rows, settings, textOf, wanted) {
  var fills = [];
  function empty(value) {
    return value == null || String(value).trim() === '';
  }
  (rows || []).forEach(function (row) {
    if (!wanted(row) || /^(NOT_INVOICE|DUPLICATE)$/.test(String(row.status || '').trim())) return;
    var needs = FILL_FIELDS_.concat(['total', 'vat_amount']).some(function (field) { return empty(row[field]); });
    var text = needs && row.file_link ? textOf(row) : null;
    if (!text) return;
    var part = documentTextOf_(row.source, text, settings);
    if (part == null) return;
    var now = extractInvoice(part, settings, {});
    var fields = {};
    FILL_FIELDS_.forEach(function (field) {
      if (!empty(row[field]) || empty(now[field])) return;
      // The mail's month keeps the row in the pack; without it only a date in the month does.
      var arrived = monthsBefore_(row.mail_date, settings.month) === 0;
      if (field === 'doc_date' && !(arrived ? nearCollectMonth_ : inCollectMonth_)(now[field], settings.month)) return;
      fields[field] = now[field];
    });
    if (now.total != null && (empty(row.total) || moneyClose_(Number(row.total), now.total, settings.amount_tolerance))) {
      ['total', 'amount_before_vat', 'vat_amount'].forEach(function (field) {
        if (empty(row[field]) && now[field] != null) fields[field] = now[field];
      });
      if (fields.total != null && empty(row.currency) && now.currency) fields.currency = now.currency;
    }
    if (Object.keys(fields).length) fills.push({ source: String(row.source || ''), fields: fields });
  });
  return fills;
}

/** The part of a file's text a row was read from ("#p2-3"); null when that part is not found. */
function documentTextOf_(source, text, settings) {
  var range = sourcePages_(source).replace('#p', '');
  if (!range) return text;
  var docs = splitDocuments(text, settings);
  for (var i = 0; i < docs.length; i++) if (docs[i].range === range) return docs[i].text;
  return null;
}

function extractInvoice(text, config, context) {
  return explainInvoice(text, config, context).fields;
}

function pageMarkerLine_(line) {
  var flat = squashExtract_(line);
  return /^עמוד\d+מתוך\d+$/.test(flat) || /^page\d+of\d+$/.test(flat);
}

function pagesFromText_(text) {
  var raw = String(text || '');
  var chunks = raw.split('\f');
  if (chunks.length > 1) {
    return chunks
      .map(function (part) {
        return part.trim();
      })
      .filter(function (part) {
        return part.length > 0;
      });
  }
  var lines = raw.split('\n');
  var pages = [];
  var buf = [];
  var i;
  for (i = 0; i < lines.length; i++) {
    buf.push(lines[i]);
    if (pageMarkerLine_(lines[i])) {
      var page = buf.join('\n').trim();
      if (page) pages.push(page);
      buf = [];
    }
  }
  var tail = buf.join('\n').trim();
  if (tail) pages.push(tail);
  if (pages.length > 1) return pages;
  return [raw];
}

function rangeLabel_(start, end) {
  return start === end ? String(start) : start + '-' + end;
}

/**
 * One entry per document title. Pages before the first title stay with the
 * first document. pages are 1-based indexes; range is "1-3" or "4".
 * @param {string|string[]} input
 * @param {Object} config
 * @return {Array<{text: string, pages: number[], range: string}>}
 */
function splitDocuments(input, config) {
  var pages = Array.isArray(input) ? input.slice() : pagesFromText_(input);
  if (!pages.length) pages = [''];
  var phrases = docTypePhrases_(config);
  var titleAt = [];
  var i;
  var n;
  for (i = 0; i < pages.length; i++) {
    var lines = extractLines_(pages[i]);
    for (n = 0; n < lines.length; n++) {
      if (titleTypeOnLine_(lines[n], phrases)) {
        titleAt.push(i);
        break;
      }
    }
  }
  if (titleAt.length < 2) {
    var only = [];
    for (i = 0; i < pages.length; i++) only.push(i + 1);
    return [{ text: pages.join('\n'), pages: only, range: rangeLabel_(1, pages.length) }];
  }
  var docs = [];
  for (n = 0; n < titleAt.length; n++) {
    var start = n === 0 ? 0 : titleAt[n];
    var end = n + 1 < titleAt.length ? titleAt[n + 1] - 1 : pages.length - 1;
    if (end < start) end = start;
    var indexes = [];
    for (i = start; i <= end; i++) indexes.push(i + 1);
    docs.push({
      text: pages.slice(start, end + 1).join('\n'),
      pages: indexes,
      range: rangeLabel_(start + 1, end + 1)
    });
  }
  return docs;
}

/**
 * One extracted row per document in the file. Multiple documents get
 * source suffix #p1-3 and notes "pages 1-3".
 */
function invoiceRowsFromText(text, config, context, sourceKey) {
  var docs = splitDocuments(text, config);
  var many = docs.length > 1;
  var rows = [];
  var fromSender = [];
  var fileVendor = null;
  var i;
  for (i = 0; i < docs.length; i++) {
    var explained = explainInvoice(docs[i].text, config, context);
    var vendorHit = explained.evidence[0];
    var guessed = !vendorHit.value || vendorHit.keyword === 'sender display name';
    fromSender.push(guessed);
    if (!guessed && fileVendor == null) fileVendor = vendorHit.value;
    var fields = explained.fields;
    // Not a column of the sheet: classifyInvoice reads it.
    fields.invoice_numbers = invoiceNumbersIn(docs[i].text, config);
    if (many) {
      var note = 'pages ' + docs[i].range;
      fields.notes = fields.notes ? String(fields.notes) + '\n' + note : note;
      if (sourceKey) fields.source = sourceKey + '#p' + docs[i].range;
    }
    rows.push(fields);
  }
  // One file comes from one vendor: a page with no vendor line uses the
  // vendor printed elsewhere in the file before the sender's display name.
  if (many && fileVendor != null) {
    for (i = 0; i < rows.length; i++) {
      if (fromSender[i]) rows[i].vendor_name = fileVendor;
    }
  }
  return rows;
}

function appendNote_(notes, line) {
  var text = notes == null ? '' : String(notes).trim();
  var add = String(line || '').trim();
  if (!add) return text;
  if (!text) return add;
  if (text.indexOf(add) >= 0) return text;
  return text + '\n' + add;
}

/**
 * Sets status and notes on one row before it is written. A notice (order or
 * subscription mail with no invoice) wins over the rule check. Otherwise the
 * reasons the rules found go to notes, so a REVIEW row says why.
 * @param {Object} fields
 * @param {{status: string, reasons: string[]}} decision classifyInvoice() result
 * @param {{status: string, notes: string}|null} notice noticeWithoutInvoice() result
 * @return {Object} fields
 */
function applyClassification(fields, decision, notice) {
  var row = fields || {};
  if (notice) {
    row.status = notice.status;
    row.notes = appendNote_(row.notes, notice.notes);
    return row;
  }
  var result = decision || { status: '', reasons: [] };
  row.status = result.status;
  var reasons = result.reasons || [];
  if (reasons.length && result.status !== 'NOT_INVOICE') {
    row.notes = appendNote_(row.notes, String(result.status).toLowerCase() + ': ' + reasons.join('; '));
  }
  return row;
}

/** Notes lines written by applyClassification; a new sort replaces them. */
var CLASSIFY_NOTE_ = /^(review|needs_manual|duplicate|ok|not an invoice):/i;

function withoutClassifyNotes_(notes) {
  return String(notes == null ? '' : notes)
    .split('\n')
    .filter(function (line) {
      return line.trim() && !CLASSIFY_NOTE_.test(line.trim());
    })
    .join('\n');
}

/** "1:REVIEW" -> {version: '1', status: 'REVIEW'}. */
function autoStatusParts_(value) {
  var text = String(value == null ? '' : value).trim();
  var at = text.indexOf(':');
  if (at < 0) return { version: '', status: '' };
  return { version: text.slice(0, at), status: text.slice(at + 1).trim().toUpperCase() };
}

/** What the system decided, for the auto_status column: "<CLASSIFY_VERSION>:<status>". */
function autoStatusValue(status, version) {
  var v = version == null ? (typeof CLASSIFY_VERSION === 'undefined' ? '' : CLASSIFY_VERSION) : version;
  return String(v) + ':' + String(status || '').trim().toUpperCase();
}

/** The plan source of a stored row: email_body, link or attachment. */
function rowSourceKind_(source) {
  var text = String(source || '').split(/\s+/)[0];
  if (/#email_body$/.test(text)) return 'email_body';
  if (/#link(#|$)/.test(text)) return 'link';
  return 'attachment';
}

/**
 * Sorts stored rows again under the current status rules, without reading
 * Gmail: the text of each file comes from `textOf` (the OCR cache). Only rows
 * `wanted` accepts and whose auto_status is from another CLASSIFY_VERSION.
 * A row with no text is left as it is. A status a person changed (it differs
 * from the one auto_status says the system set) is kept: only auto_status is
 * brought up to date. Duplicates are checked against the rows above, in sheet
 * order, as they were when the rows were first written. Pure.
 * @param {Array<Object>} rows every stored row, sheet order
 * @param {Object} settings extraction config
 * @param {function(Object): (string|null)} textOf
 * @param {function(Object): boolean=} wanted
 * @param {string=} version CLASSIFY_VERSION by default
 * @return {{rows: Array<Object>, changes: Array<{source: string, before: string, status: string, notes: string, auto_status: string, manual: boolean}>, skipped: number}}
 */
function reclassifyRows(rows, settings, textOf, wanted, version) {
  var v = version == null ? CLASSIFY_VERSION : String(version);
  var list = (rows || []).map(function (row) {
    var copy = {};
    var keys = Object.keys(row || {});
    for (var k = 0; k < keys.length; k++) copy[keys[k]] = row[keys[k]];
    return copy;
  });
  var perFile = {};
  var i;
  for (i = 0; i < list.length; i++) {
    var key = list[i].file_link ? driveFileKey_(list[i].file_link) : '';
    if (key) perFile[key] = (perFile[key] || 0) + 1;
  }
  var changes = [];
  var skipped = 0;
  for (i = 0; i < list.length; i++) {
    var row = list[i];
    if (wanted && !wanted(row)) continue;
    var auto = autoStatusParts_(row.auto_status);
    if (auto.version === v) continue;
    var text = row.file_link ? textOf(row) : null;
    if (text == null || text === '') {
      skipped++;
      continue;
    }
    var fields = {};
    var names = Object.keys(row);
    for (var n = 0; n < names.length; n++) fields[names[n]] = row[names[n]];
    fields.status = '';
    fields.notes = withoutClassifyNotes_(row.notes);
    fields.invoice_numbers = invoiceNumbersIn(documentTextOf_(row.source, text, settings) || '', settings);
    var single = perFile[driveFileKey_(row.file_link)] === 1;
    var notice = single
      ? noticeWithoutInvoice(text) || notInvoiceNotice(text, fields, settings, rowSourceKind_(row.source))
      : null;
    applyClassification(fields, classifyInvoice(fields, settings, list.slice(0, i)), notice);
    var current = String(row.status || '').trim().toUpperCase();
    var manual = !!auto.status && auto.status !== current;
    var next = {
      status: manual ? row.status : fields.status,
      notes: manual ? row.notes : fields.notes,
      auto_status: autoStatusValue(fields.status, v)
    };
    changes.push({
      source: String(row.source || ''),
      before: current,
      status: next.status,
      notes: next.notes,
      auto_status: next.auto_status,
      manual: manual
    });
    row.status = next.status;
    row.notes = next.notes;
    row.auto_status = next.auto_status;
  }
  return { rows: list, changes: changes, skipped: skipped };
}

function moneyClose_(left, right, tolerance) {
  var tol = Number(tolerance);
  if (!isFinite(tol)) tol = 1;
  return Math.abs(left - right) <= tol;
}

/**
 * @param {Object} fields extractInvoice() result
 * @param {Object} config
 * @param {Array<Object>=} existing rows already stored, every mailbox; see duplicateOf_
 * @return {{status: string, reasons: string[]}}
 */
/**
 * Order confirmation or subscription mail that never becomes an invoice.
 * @return {{status: string, notes: string}|null}
 */
/** Words of a shop's order mail: not a tax document by themselves. */
var ORDER_NOTICE_PHRASES_ = ['סיכום הזמנה', 'אישור הזמנה', 'הזמנה נקלטה', 'order summary', 'order confirmation', 'order received'];
/** A tax document title with its number: חשבונית מס 1234, קבלה מס' 5678, Invoice #A-12. */
var NUMBERED_TAX_TITLE_ =
  /(חשבונית\s*מס(\s*\/?\s*קבלה)?|חשבונית|קבלה|tax\s+invoice|invoice|receipt)\s*(מס['׳"]?|מספר|no\.?|number|#)?\s*[:.]?\s*[A-Z0-9-]*\d{2,}/i;

/**
 * An order confirmation ("סיכום הזמנה", "הזמנה נקלטה, בהמתנה לאישור") is not
 * an invoice, even when it mentions one ("חשבונית תישלח"). It stays one only
 * with a numbered invoice or receipt title.
 * @return {{status: string, notes: string}|null}
 */
function orderNotice_(text) {
  var sample = String(text || '');
  var hit = false;
  for (var i = 0; i < ORDER_NOTICE_PHRASES_.length && !hit; i++) hit = phraseHits_(sample, ORDER_NOTICE_PHRASES_[i]);
  if (!hit) return null;
  if (NUMBERED_TAX_TITLE_.test(normalizeExtractText(sample))) return null;
  return { status: 'NOT_INVOICE', notes: 'not an invoice: order confirmation without a numbered invoice or receipt' };
}

function noticeWithoutInvoice(text) {
  var sample = String(text || '');
  var order = orderNotice_(sample);
  if (order) return order;
  var notice =
    phraseHits_(sample, 'order confirmation') ||
    phraseHits_(sample, 'subscription') ||
    phraseHits_(sample, 'renews') ||
    phraseHits_(sample, 'renewal') ||
    phraseHits_(sample, 'payment') ||
    phraseHits_(sample, 'הזמנה');
  var invoice =
    phraseHits_(sample, 'חשבונית') ||
    phraseHits_(sample, 'קבלה') ||
    phraseHits_(sample, 'invoice') ||
    phraseHits_(sample, 'receipt');
  if (!notice || invoice) return null;
  return { status: 'NOT_INVOICE', notes: 'check for invoice' };
}

/** Below this many characters a file was not really read: it stays REVIEW. */
var UNREAD_TEXT_CHARS = 40;
/** Above this many characters a file with no invoice title is a long document. */
var LONG_DOCUMENT_CHARS = 15000;

/**
 * A line that is an invoice title: starts with a doc-type phrase or with
 * Invoice / Receipt / Credit note. A line in visual order (reversed Hebrew)
 * counts too, so a reversed invoice is not thrown out.
 * @return {boolean}
 */
function hasInvoiceTitle_(text, config) {
  var phrases = docTypePhrases_(config);
  var lines = extractLines_(text);
  var i;
  for (i = 0; i < lines.length; i++) {
    if (titleTypeOnLine_(lines[i], phrases)) return true;
    if (titleTypeOnLine_(reverseExtract_(lines[i]), phrases)) return true;
    if (/^(tax\s+)?(invoice|receipt|credit\s+note)\b/i.test(lines[i])) return true;
  }
  return !!englishInvoiceTitle_(lines);
}

/**
 * A file or mail body that is not an invoice at all: a spec chapter, a plan,
 * a mail that only talks about an invoice. Such a row stays on the sheet as
 * NOT_INVOICE, with the reason, and is left out of the pack. The original
 * file is kept as it is.
 * @param {string} text the document text
 * @param {Object} fields extractInvoice() result
 * @param {Object} config
 * @param {string=} source attachment, link, email_body
 * @return {{status: string, notes: string}|null}
 */
function notInvoiceNotice(text, fields, config, source) {
  var flat = normalizeExtractText(text);
  if (flat.replace(/\s/g, '').length < UNREAD_TEXT_CHARS) return null;
  var doc = fields || {};
  var hasTotal = doc.total != null && doc.total !== '';
  var title = hasInvoiceTitle_(flat, config);
  if (source === 'email_body' || source === 'body-pdf') {
    if (title && hasTotal) return null;
    return { status: 'NOT_INVOICE', notes: 'not an invoice: mail text without an invoice title and a total' };
  }
  if (title) {
    // A plan or a list can say "קבלה" (the reception room) or "חשבונית" in
    // passing. An invoice also has a total or a document number.
    var number = doc.doc_number != null && String(doc.doc_number).trim() !== '';
    if (!hasTotal && !number) {
      return { status: 'NOT_INVOICE', notes: 'not an invoice: an invoice word, but no total and no document number' };
    }
    // A contract or a specification mentions invoices and numbers its pages.
    if (flat.length > LONG_DOCUMENT_CHARS && (!hasTotal || !doc.doc_date)) {
      return { status: 'NOT_INVOICE', notes: 'not an invoice: long document without both a total and a date' };
    }
    return null;
  }
  if (flat.length > LONG_DOCUMENT_CHARS) {
    return { status: 'NOT_INVOICE', notes: 'not an invoice: long document without an invoice title' };
  }
  if (!hasTotal) return { status: 'NOT_INVOICE', notes: 'not an invoice: no invoice title and no total' };
  return null;
}

var SEVERAL_INVOICES_REASON = 'several invoices in one file: ';

function classifyInvoice(fields, config, existing) {
  var settings = config || {};
  var doc = fields || {};
  var reasons = [];
  if (doc.doc_type === 'not_invoice') {
    return { status: 'NOT_INVOICE', reasons: ['not an invoice'] };
  }
  var repeated = duplicateOf_(doc, existing);
  if (repeated) {
    return { status: 'DUPLICATE', reasons: [duplicateReason_(repeated, doc)] };
  }
  // One row holds one total and one date, so a person has to look.
  var numbers = doc.invoice_numbers || [];
  if (numbers.length > 1) reasons.push(SEVERAL_INVOICES_REASON + numbers.slice(0, 10).join(', '));
  if (monthsBefore_(doc.doc_date, settings.month) != null && !nearCollectMonth_(doc.doc_date, settings.month)) {
    reasons.push('document date is not in this month or the one before');
  }
  if (!doc.doc_type) reasons.push('document type was not found');
  var before = doc.amount_before_vat;
  var vat = doc.vat_amount;
  var total = doc.total;
  var rate = Number(settings.vat_rate);
  if (!isFinite(rate)) rate = 0.18;
  if (before != null && vat != null && total != null) {
    if (!moneyClose_(before + vat, total, settings.amount_tolerance)) {
      reasons.push('total does not equal amount before VAT plus VAT');
    }
  } else if (total != null && (before == null || vat == null)) {
    reasons.push('VAT breakdown was not found');
  } else if (total == null) {
    reasons.push('total was not found');
  }
  var tol = Number(settings.amount_tolerance);
  if (!isFinite(tol)) tol = 1;
  if (vat != null && total != null && Math.abs(total) > tol && moneyClose_(Math.abs(vat), Math.abs(total), tol)) {
    reasons.push('VAT equals total');
  }
  var expectedVat = expectedVatFromTotal_(total, rate);
  if (vat != null && expectedVat != null && !moneyClose_(Math.abs(vat), expectedVat, tol)) {
    reasons.push('VAT is not the configured rate');
  }
  if (doc.doc_type === 'receipt') reasons.push('not valid for VAT deduction alone');
  var allocationAt = settings.allocation_threshold;
  var taxable = doc.doc_type === 'tax_invoice' || doc.doc_type === 'tax_invoice_receipt';
  if (allocationAt != null && total != null && taxable && Math.abs(total) >= Number(allocationAt) && !doc.allocation_number) {
    reasons.push('missing allocation number');
  }
  var minimum = Number(settings.confidence_threshold);
  if (!isFinite(minimum)) minimum = 0.7;
  if (!(Number(doc.confidence) >= minimum)) reasons.push('low confidence');
  if (reasons.length) return { status: 'REVIEW', reasons: reasons };
  return { status: 'OK', reasons: [] };
}

/** A DUPLICATE or NOT_INVOICE row is never the original of another row. */
function canBeOriginal_(row) {
  var status = String((row && row.status) || '').trim().toUpperCase();
  return status !== 'DUPLICATE' && status !== 'NOT_INVOICE';
}

function driveFileKey_(link) {
  var text = String(link || '').trim();
  var id = /\/d\/([^/?#]+)/.exec(text) || /[?&]id=([^&#]+)/.exec(text);
  return id ? id[1] : text;
}

/** The page range of a file split into documents: "#p1-2", or "" for the whole file. */
function sourcePages_(source) {
  var found = /#p[\d-]+$/.exec(String(source || ''));
  return found ? found[0] : '';
}

/**
 * The stored row this document repeats, across every mailbox:
 * the same saved file (Drive keeps one file for the same name and bytes),
 * the same vendor id and number, or, without a vendor id, the same number,
 * type and total. The vendor name is not compared: without a printed name
 * it is the sender's display name, which differs between mailboxes.
 * An invoice and its receipt keep their own numbers and stay apart.
 * @return {{row: Object, reason: string}|null}
 */
function duplicateOf_(fields, existing) {
  if (!fields) return null;
  var rows = existing || [];
  var file = fields.file_link ? driveFileKey_(fields.file_link) : '';
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || !canBeOriginal_(row)) continue;
    if (fields.source && row.source === fields.source) continue;
    if (file && row.file_link && driveFileKey_(row.file_link) === file && sourcePages_(row.source) === sourcePages_(fields.source)) {
      return { row: row, reason: 'same file' };
    }
    if (!fields.doc_number || String(row.doc_number || '') !== String(fields.doc_number)) continue;
    if (fields.vendor_id) {
      if (String(row.vendor_id || '') === String(fields.vendor_id)) {
        return { row: row, reason: 'same vendor id and document number' };
      }
      continue;
    }
    if (row.vendor_id || fields.total == null || fields.total === '') continue;
    if (String(row.doc_type || '') !== String(fields.doc_type || '')) continue;
    if (Number(row.total) !== Number(fields.total)) continue;
    return { row: row, reason: 'same document number, type and total' };
  }
  return null;
}

/** Names the mailbox that has the original, when it is another one. */
function duplicateReason_(found, fields) {
  var first = String((found.row && found.row.mailbox) || '').trim();
  var own = String((fields && fields.mailbox) || '').trim();
  if (first && first.toLowerCase() !== own.toLowerCase()) return found.reason + ', first in ' + first;
  return found.reason;
}

if (typeof module !== 'undefined') {
  module.exports = {
    CLASSIFY_VERSION: CLASSIFY_VERSION,
    reclassifyRows: reclassifyRows,
    fillEmptyFields: fillEmptyFields,
    amountChoices: amountChoices,
    invoiceNumbersIn: invoiceNumbersIn,
    autoStatusValue: autoStatusValue,
    withoutClassifyNotes_: withoutClassifyNotes_,
    rowSourceKind_: rowSourceKind_,
    EXTRACT_VERSION: EXTRACT_VERSION,
    normalizeExtractText: normalizeExtractText,
    logicalHebrewText: logicalHebrewText,
    extractInvoice: extractInvoice,
    explainInvoice: explainInvoice,
    splitDocuments: splitDocuments,
    invoiceRowsFromText: invoiceRowsFromText,
    keywordPages: keywordPages,
    noticeWithoutInvoice: noticeWithoutInvoice,
    notInvoiceNotice: notInvoiceNotice,
    classifyInvoice: classifyInvoice,
    applyClassification: applyClassification
  };
}
