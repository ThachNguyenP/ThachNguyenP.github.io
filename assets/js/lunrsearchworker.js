// Builds and queries the lunr index off the main thread. Only post titles
// are indexed. The pipeline is adapted for Vietnamese:
//  - the trimmer keeps letters with diacritics (lunr's own uses \W, which
//    turned "được" into "c" and "đường" into "ng");
//  - the English stemmer only touches ASCII words, and there is no English
//    stop-word list (it would drop "an", "do", "to"... from Vietnamese);
//  - every word is also indexed without diacritics, so "chat dam" finds
//    "chất đạm";
//  - a query needs all of its words, and the last word may be a prefix
//    ("dinh dư"). Results are sorted by date (newest first), then title.
var searchDocuments = [];
var searchIndex = null;
var ready = null;

var EDGE_NON_WORD = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
var ASCII_ONLY = /^[\x00-\x7f]*$/;

function fold(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

function setupPipelines() {
    var trimmer = function (token) {
        return token.update(function (s) { return s.replace(EDGE_NON_WORD, ''); });
    };
    var asciiStemmer = function (token) {
        return ASCII_ONLY.test(token.toString()) ? lunr.stemmer(token) : token;
    };
    lunr.Pipeline.registerFunction(trimmer, 'viTrimmer');
    lunr.Pipeline.registerFunction(asciiStemmer, 'asciiStemmer');

    // Besides the normal tokens, also index a punctuation-free copy of words
    // like "Next.js" or "async/await" (so "nextjs" finds them), their parts
    // ("008.Docker" -> "docker"), and copies without diacritics (so "duong"
    // finds "đường").
    var tokenizer = function (obj) {
        var tokens = lunr.tokenizer(obj == null ? obj : String(obj).normalize('NFC'));
        var extra = [];
        for (var i = 0; i < tokens.length; i++) {
            var s = tokens[i].toString();
            var variants = {};
            var forms = [s.replace(/[.\-_\/]/g, '')].concat(s.split(/[.\/_]+/));
            for (var f = 0; f < forms.length; f++) {
                var form = forms[f].replace(EDGE_NON_WORD, '');
                variants[form] = true;
                variants[fold(form)] = true;
            }
            variants[fold(s)] = true;
            for (var v in variants) {
                if (v !== s && v.length > 1) extra.push(new lunr.Token(v, tokens[i].metadata));
            }
        }
        return tokens.concat(extra);
    };
    return { trimmer: trimmer, asciiStemmer: asciiStemmer, tokenizer: tokenizer };
}

function buildIndex(docs) {
    var p = setupPipelines();
    searchDocuments = docs;
    searchIndex = lunr(function () {
        this.pipeline.reset();
        this.pipeline.add(p.trimmer, p.asciiStemmer);
        this.searchPipeline.reset();
        this.searchPipeline.add(p.asciiStemmer);
        this.tokenizer = p.tokenizer;
        this.ref('id');
        this.field('title');
        for (var i = 0; i < docs.length; i++) {
            this.add({ id: i, title: docs[i].title || '' });
        }
    });
    return searchIndex;
}

function queryWords(term) {
    return String(term).normalize('NFC').toLowerCase()
        .split(/[\s\-]+/)
        .map(function (w) { return w.replace(EDGE_NON_WORD, '').replace(/[:*~^+]/g, ''); })
        .filter(function (w) { return w.length > 0; });
}

function search(term) {
    var words = queryWords(term);
    if (!words.length) return [];

    // One lunr query per word; a document has to match every word.
    var matched = {};
    words.forEach(function (w, i) {
        var isLast = i === words.length - 1;
        var hits = searchIndex.query(function (q) {
            q.term(w, { boost: 10 });
            if (isLast) q.term(w, { usePipeline: false, wildcard: lunr.Query.wildcard.TRAILING });
        });
        hits.forEach(function (h) {
            matched[h.ref] = (matched[h.ref] || 0) + 1;
        });
    });

    // Newest first (dates are "YYYY/MM/DD", pages without a date go last),
    // then by title, comparing numbers by value ("9" before "10").
    var results = [];
    for (var ref in matched) {
        if (matched[ref] !== words.length) continue;
        var doc = searchDocuments[ref];
        results.push({ url: doc.url, title: doc.title || '', date: doc.date || '' });
    }
    results.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.title.localeCompare(b.title, 'vi', { numeric: true, sensitivity: 'base' });
    });
    return results;
}

function init(base) {
    importScripts(base + '/assets/js/lunr.js');
    return fetch(base + '/search.json')
        .then(function (r) { return r.json(); })
        .then(buildIndex);
}

self.onmessage = function (e) {
    var msg = e.data;
    if (msg.type === 'init') {
        if (!ready) {
            try { ready = init(msg.base); } catch (err) { ready = Promise.reject(err); }
            ready.catch(function () { ready = null; });
        }
        ready.then(function () { self.postMessage({ type: 'ready' }); },
                   function () { self.postMessage({ type: 'error' }); });
    } else if (msg.type === 'search') {
        (ready || Promise.reject(new Error('not initialised'))).then(function () {
            self.postMessage({ type: 'results', id: msg.id, results: search(msg.term) });
        }).catch(function () {
            self.postMessage({ type: 'results', id: msg.id, error: true });
        });
    }
};
