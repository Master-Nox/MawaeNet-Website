/* ==========================================================================
   MawaeNet — pages/cipher.js  (/cipher — Alyrian Cipher)

   Algorithm (documented per owner decision — the legacy copy promised
   bidirectional translation but only encoded; this implements both):

   ENCODE, per whitespace-separated token:
     1. vowelcount = occurrences of vowels (a e i o u y, both cases) in the
        RAW token, counted BEFORE punctuation stripping.
     2. letters = alphabetic chars of the token; non-letters saved by index.
     3. lengthforkey = len(letters); while > 5 subtract 6  → 0..5.
     4. Each letter is shifted with the Vigenère key (cyclic, case-insensitive;
        non-letter key chars ignored): out = (idx(letter)+idx(keyChar)) % 26.
     5. Three-char affix: A = LOWALPHABET[clamp(vowelcount-1)],
        B = vowels[clamp(lengthforkey-1)], C = first letter (lowercased).
        Even letter-count → affix is a PREFIX; odd → SUFFIX.
     6. Saved non-letters re-inserted: even → index 0 stays 0, others +3;
        odd → index 0 stays 0, trailing one +3, interior stay.
     7. If the first LETTER was uppercase, result is capitalized.

   DECODE is the inverse: peel the affix (prefix when encoded token length is
   odd ⇔ even letter count; suffix when even), reverse the Vigenère shifts
   with the same key, verify the affix is consistent (B must equal
   vowels[lengthforkey-1] of the recovered body, A must equal
   LOWALPHABET[vowelcount-1] of the decoded word), re-insert saved
   punctuation, and restore capitalization. When neither placement verifies
   (legacy cipher is lossy with heavy punctuation), the first candidate is
   used as a best effort — no crash, ever.

   Legacy bug fixes applied here:
     - punctuation-only tokens pass through instead of aborting the message;
     - non-letter Vigenère key chars are ignored instead of crashing;
     - zero-vowel words clamp to index 0 instead of LOWALPHABET[-1];
     - lengthforkey 0 / multiples of 6 clamp into the vowels table instead
       of wrapping to vowels[-1].
   ========================================================================== */
(function () {
  'use strict';

  var LOW = 'abcdefghijklmnopqrstuvwxyz';
  var VOWELS = ['a', 'e', 'i', 'o', 'u', 'y'];
  var DEFAULT_KEY = 'Alyra';

  function isAlpha(ch) { return /[a-zA-Z]/.test(ch); }
  function isVowel(ch) { return VOWELS.indexOf(ch.toLowerCase()) !== -1; }
  function clampIdx(i, len) {
    if (i < 0) i = 0;
    if (i >= len) i = len - 1;
    return i;
  }

  /* Sanitize the Vigenère key: letters only (legacy crashed on digits etc). */
  function keyLetters(key) {
    var out = [];
    for (var i = 0; i < key.length; i++) {
      var c = key.charAt(i);
      if (isAlpha(c)) out.push(c.toLowerCase());
    }
    return out;
  }

  function vowelCount(text) {
    var n = 0;
    for (var i = 0; i < text.length; i++) if (isVowel(text.charAt(i))) n++;
    return n;
  }

  function splitToken(token) {
    var letters = [], saved = [];
    for (var i = 0; i < token.length; i++) {
      var c = token.charAt(i);
      if (isAlpha(c)) letters.push(c);
      else saved.push({ idx: i, ch: c });
    }
    return { letters: letters, saved: saved };
  }

  function lengthForKey(n) {
    var L = n;
    while (L > 5) L -= 6;
    return L; // 0..5
  }

  function affixChars(letters, vowelcount) {
    var L = lengthForKey(letters.length);
    var A = LOW[clampIdx(vowelcount - 1, 26)];          // fix: 0-vowel words
    var B = VOWELS[clampIdx(L - 1, 6)];                 // fix: len%6==0 words
    var C = letters.length ? letters[0].toLowerCase() : 'a';
    return [A, B, C];
  }

  /* Re-insert saved non-letters (encode direction). */
  function reinsertEncode(word, saved, isEven) {
    if (!saved.length) return word;
    var out = word.split('');
    for (var i = 0; i < saved.length; i++) {
      var s = saved[i];
      var p = isEven
        ? (s.idx === 0 ? 0 : s.idx + 3)
        : (s.idx === 0 ? 0 : (i === saved.length - 1 ? s.idx + 3 : s.idx));
      out.splice(p, 0, s.ch);
    }
    return out.join('');
  }

  function encodeToken(token, key) {
    var sp = splitToken(token);
    var letters = sp.letters, saved = sp.saved;
    if (!letters.length) return token; // fix: punctuation-only token passes through
    var aff = affixChars(letters, vowelCount(token));
    var enc = [];
    for (var i = 0; i < letters.length; i++) {
      var li = LOW.indexOf(letters[i].toLowerCase());
      var ki = key.length ? LOW.indexOf(key[i % key.length]) : 0;
      enc.push(LOW[(li + ki) % 26]);
    }
    var isEven = letters.length % 2 === 0;
    var word = isEven ? aff.join('') + enc.join('') : enc.join('') + aff.join('');
    word = reinsertEncode(word, saved, isEven);
    var first = letters[0];
    if (first === first.toUpperCase() && first !== first.toLowerCase()) {
      word = word.charAt(0).toUpperCase() + word.slice(1);
    }
    return word;
  }

  /* One decode candidate: peel affix letters, reverse Vigenère, verify,
     then re-insert saved punctuation by inverting the encode placement. */
  function decodeCandidate(token, letters, savedList, affix, bodyLetters, key) {
    if (!bodyLetters.length || !affix.length) return null;
    var A = affix[0].toLowerCase(), B = affix[1], C = affix[2].toLowerCase();
    if (!isAlpha(affix[0]) || !isAlpha(affix[2])) return null;

    var dec = [];
    for (var i = 0; i < bodyLetters.length; i++) {
      var li = LOW.indexOf(bodyLetters[i].toLowerCase());
      var ki = key.length ? LOW.indexOf(key[i % key.length]) : 0;
      dec.push(LOW[((li - ki) % 26 + 26) % 26]);
    }
    var decoded = dec.join('');

    /* Consistency checks against the affix definition. */
    if (B !== VOWELS[clampIdx(lengthForKey(bodyLetters.length) - 1, 6)]) return null;
    if (A !== LOW[clampIdx(vowelCount(decoded) - 1, 26)]) return null;
    if (C !== decoded.charAt(0).toLowerCase()) return null;

    /* Re-insert saved punctuation. The encode +3 offset is exactly cancelled
       by dropping the 3-char affix, so saved chars return to their original
       token position (inserted in ascending order, as encode did). */
    var chars = decoded.split('');
    for (var j = 0; j < savedList.length; j++) {
      chars.splice(Math.max(0, savedList[j].pos), 0, savedList[j].ch);
    }
    var word = chars.join('');
    if (/^[A-Z]/.test(token)) word = word.charAt(0).toUpperCase() + word.slice(1);
    return word;
  }

  function decodeToken(token, key) {
    var letters = [], savedList = [];
    for (var i = 0; i < token.length; i++) {
      var c = token.charAt(i);
      if (isAlpha(c)) letters.push(c);
      else savedList.push({ pos: i, ch: c });
    }
    if (letters.length < 4) return token; // can't carry affix + body
    var candidates = [
      [letters.slice(0, 3), letters.slice(3)],   // encoded had even letter count (prefix affix)
      [letters.slice(-3), letters.slice(0, -3)]  // encoded had odd letter count (suffix affix)
    ];
    for (var k = 0; k < candidates.length; k++) {
      var r = decodeCandidate(token, letters, savedList, candidates[k][0], candidates[k][1], key);
      if (r !== null) return r;
    }
    return token; // lossy legacy cipher: best effort, never crash
  }

  function translate(text, key, mode) {
    var kl = keyLetters(key);
    if (!kl.length) return { error: 'Key must contain at least one letter (A–Z).', text: '' };
    var tokens = text.split(/\s+/).filter(function (t) { return t.length; });
    var out = tokens.map(function (t) {
      return mode === 'decode' ? decodeToken(t, kl) : encodeToken(t, kl);
    });
    return { error: null, text: out.join(' ') };
  }

  /* ---------- page ---------- */
  var state = { mode: 'encode', key: DEFAULT_KEY };

  // Shared implementation: assets/js/escape.js (window.MawaeEscape), loaded
  // before this file in index.html.
  function esc(s) { return window.MawaeEscape(s); }

  function render() {
    return '<section class="route-enter tool-route">' +
      '<div class="tool-header">' +
        '<div class="eyebrow">MawaeNet <span class="slash">/</span> Alyrian Cipher</div>' +
        '<h1>Alyrian Cipher</h1>' +
        '<p>This is a simple translator that translates English to Alyrian and vice versa. ' +
        'The Alyrian language is a fictional language created for the purpose of this cipher. ' +
        'It uses a combination of the Vigenère cipher and a custom substitution cipher based on vowel counts and word lengths.</p>' +
      '</div>' +

      '<div class="panel cipher-controls">' +
        '<div class="control-row">' +
          '<div class="field mode-field">' +
            '<label class="mode-label">Mode</label>' +
            '<div class="mode-switch" role="tablist" aria-label="Cipher mode">' +
              '<button type="button" class="mode-btn active" data-mode="encode" role="tab" aria-selected="true">Encode</button>' +
              '<button type="button" class="mode-btn" data-mode="decode" role="tab" aria-selected="false">Decode</button>' +
            '</div>' +
          '</div>' +
          '<div class="field key-field">' +
            '<label for="cipher-key">Enter the Vigenère Key:</label>' +
            '<input id="cipher-key" type="text" value="' + esc(state.key) + '" autocomplete="off" spellcheck="false">' +
            '<div class="helper" id="key-helper" hidden>Letters A–Z only — non-letters ignored.</div>' +
          '</div>' +
          '<div class="control-actions">' +
            '<button type="button" class="btn-ghost" id="cipher-swap" title="Move output into input and flip mode">Swap ⇅</button>' +
            '<button type="button" class="btn-ghost" id="cipher-clear">Clear</button>' +
          '</div>' +
        '</div>' +
        '<div class="field">' +
          '<label for="cipher-input">Enter the text you want to translate to Alyrian:</label>' +
          '<textarea id="cipher-input" rows="4" placeholder="Type English (or Alyrian) text here…"></textarea>' +
        '</div>' +
      '</div>' +

      '<div class="output-card">' +
        '<div class="output-head">' +
          '<span class="output-label" id="cipher-out-label">Alyrian Output</span>' +
          '<span class="output-meta" id="cipher-out-meta"></span>' +
          '<button type="button" class="btn-ghost copy-btn" id="cipher-copy">Copy</button>' +
        '</div>' +
        '<div class="output-body" id="cipher-output"><span class="placeholder">Translated text appears here as you type.</span></div>' +
      '</div>' +
      '</section>';
  }

  function mount(root) {
    var input = root.querySelector('#cipher-input');
    var keyInput = root.querySelector('#cipher-key');
    var helper = root.querySelector('#key-helper');
    var outEl = root.querySelector('#cipher-output');
    var labelEl = root.querySelector('#cipher-out-label');
    var metaEl = root.querySelector('#cipher-out-meta');
    var copyBtn = root.querySelector('#cipher-copy');

    function refresh() {
      var text = input.value;
      var key = keyInput.value;
      var kl = keyLetters(key);
      helper.hidden = !(key.length > 0 && kl.length === 0);
      if (!text.trim()) {
        outEl.innerHTML = '<span class="placeholder">Translated text appears here as you type.</span>';
        metaEl.textContent = '';
        return;
      }
      var res = translate(text, key, state.mode);
      if (res.error) {
        outEl.innerHTML = '<span class="placeholder warn">' + esc(res.error) + '</span>';
        metaEl.textContent = '';
        return;
      }
      outEl.textContent = res.text;
      var words = res.text.trim() ? res.text.trim().split(/\s+/).length : 0;
      metaEl.textContent = res.text.length + ' chars · ' + words + ' words';
    }

    input.addEventListener('input', refresh);
    keyInput.addEventListener('input', refresh);

    function setMode(mode) {
      state.mode = mode;
      root.querySelectorAll('.mode-btn').forEach(function (b) {
        var on = b.getAttribute('data-mode') === mode;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      labelEl.textContent = mode === 'encode' ? 'Alyrian Output' : 'English Output';
    }

    root.querySelectorAll('.mode-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMode(btn.getAttribute('data-mode'));
        refresh();
      });
    });

    root.querySelector('#cipher-clear').addEventListener('click', function () {
      input.value = '';
      refresh();
      input.focus();
    });

    root.querySelector('#cipher-swap').addEventListener('click', function () {
      var out = outEl.textContent;
      if (out && !outEl.querySelector('.placeholder')) {
        input.value = out;
        setMode(state.mode === 'encode' ? 'decode' : 'encode');
      }
      refresh();
    });

    copyBtn.addEventListener('click', function () {
      var txt = outEl.textContent;
      if (!txt || outEl.querySelector('.placeholder')) return;
      function done() {
        copyBtn.textContent = 'Copied ✓';
        copyBtn.classList.add('copied');
        setTimeout(function () { copyBtn.textContent = 'Copy'; copyBtn.classList.remove('copied'); }, 1600);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done, done);
      } else { done(); }
    });

    refresh();
  }

  window.MawaeCipher = { render: render, mount: mount, translate: translate };
})();