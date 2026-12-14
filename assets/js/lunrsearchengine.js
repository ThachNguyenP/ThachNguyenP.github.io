// Site search. Nothing is downloaded until the visitor opens the search box:
// then a Web Worker fetches lunr.js and /search.json (post titles only) and builds the index
// once, off the main thread, so typing in the box never stutters.
var searchWorker = null;
var searchReady = null;
var searchSeq = 0;
var searchPending = {};

function getSearchWorker() {
    if (searchWorker) return searchWorker;
    var base = document.body.getAttribute('data-baseurl') || '';
    searchWorker = new Worker(base + '/assets/js/lunrsearchworker.js');
    searchWorker.onmessage = function (e) {
        var msg = e.data;
        if (msg.type === 'results' && searchPending[msg.id]) {
            var p = searchPending[msg.id];
            delete searchPending[msg.id];
            if (msg.error) p.reject(new Error('search failed')); else p.resolve(msg.results);
        }
    };
    return searchWorker;
}

function ensureSearchIndex() {
    if (searchReady) return searchReady;
    var worker = getSearchWorker();
    var base = document.body.getAttribute('data-baseurl') || '';
    searchReady = new Promise(function (resolve, reject) {
        var onMsg = function (e) {
            if (e.data.type !== 'ready' && e.data.type !== 'error') return;
            worker.removeEventListener('message', onMsg);
            if (e.data.type === 'ready') resolve(); else reject(new Error('index failed'));
        };
        worker.addEventListener('message', onMsg);
        worker.postMessage({ type: 'init', base: base });
    });
    searchReady.catch(function () { searchReady = null; });
    return searchReady;
}

function runSearch(term) {
    return ensureSearchIndex().then(function () {
        return new Promise(function (resolve, reject) {
            var id = ++searchSeq;
            searchPending[id] = { resolve: resolve, reject: reject };
            getSearchWorker().postMessage({ type: 'search', id: id, term: term });
        });
    });
}

function lunr_search(term) {
    $("body").addClass("modal-open");
    $('#lunrsearchresults').stop(true, true).show();

    // Insert the modal without "show", then add it on the next frame so
    // Bootstrap's own fade + slide-down transition plays.
    document.getElementById('lunrsearchresults').innerHTML = '<div id="resultsmodal" class="modal fade d-block"  tabindex="-1" role="dialog" aria-labelledby="resultsmodal"> <div class="modal-dialog shadow" role="document"> <div class="modal-content"> <div class="modal-header" id="modtit"> <button type="button" class="close" id="btnx" data-dismiss="modal" aria-label="Close"> &times; </button> </div> <div class="modal-body"> <ul class="mb-0"> </ul>    </div> <div class="modal-footer"><button id="btnx" type="button" class="btn btn-primary btn-sm" data-dismiss="modal">Close</button></div></div> </div></div>';
    var list = document.querySelectorAll('#lunrsearchresults ul')[0];
    if (term) {
        document.getElementById('modtit').innerHTML = "<h5 class='modal-title'>Search results for '" + term + "'</h5>" + document.getElementById('modtit').innerHTML;
        list.innerHTML = "<li class='lunrsearchresult'>Searching...</li>";
        runSearch(term).then(function (results) {
            list.innerHTML = '';
            if (results.length > 0) {
                for (var i = 0; i < results.length; i++) {
                    var doc = results[i];
                    var meta = doc['date'] ? "<span class='body'>" + doc['date'] + "</span>" : '';
                    list.innerHTML = list.innerHTML + "<li class='lunrsearchresult'><a href='" + doc['url'] + "'><span class='title'>" + (doc['title'] || doc['url']) + "</span><small>" + meta + "<span class='url'>" + doc['url'] + "</span></small></a></li>";
                }
            } else {
                list.innerHTML = "<li class='lunrsearchresult'>Sorry, no results found. Close & try a different search!</li>";
            }
        }).catch(function () {
            list.innerHTML = "<li class='lunrsearchresult'>Search is unavailable right now. Please try again.</li>";
        });
    }
    var modal = document.getElementById('resultsmodal');
    modal.offsetHeight; // force reflow so the transition starts from the hidden state
    requestAnimationFrame(function () { modal.classList.add('show'); });
    return false;
}

function lunr_close_results() {
    var modal = document.getElementById('resultsmodal');
    if (!modal || !modal.classList.contains('show')) return;
    modal.classList.remove('show');            // fade out + slide up (Bootstrap transition)
    var done = false;
    var finish = function () {
        if (done) return;
        done = true;
        $('#lunrsearchresults').hide();
        $("body").removeClass("modal-open");
        var input = document.getElementById('lunrsearch');
        if (input) { input.focus(); input.select(); }
    };
    $(modal).one('transitionend', finish);
    setTimeout(finish, 350);                   // fallback if transitionend never fires
}

$(function () {
    // Start loading the index as soon as the search box is opened or focused,
    // so it is usually ready by the time the visitor presses Enter.
    $('.show-search').on('click', ensureSearchIndex);
    $('#lunrsearch').on('focus', ensureSearchIndex);

    // Close buttons (× in header, "Close" in footer)
    $("#lunrsearchresults").on('click', '#btnx', lunr_close_results);

    // Click on the dark backdrop (outside .modal-dialog)
    $("#lunrsearchresults").on('click', '.modal', function (e) {
        if (e.target === this) lunr_close_results();
    });

    // Escape: first press closes the results, next press hides the search box
    $(document).on('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if ($('body').hasClass('modal-open')) {
            lunr_close_results();
            return;
        }
        var $search = $('.bd-search');
        if ($search.hasClass('search--show')) {
            $search.removeClass('search--show');
            $('#lunrsearch').trigger('blur');
        }
    });
});
