/*
 * Greenline Bus Booking v1.3.3
 * Route search + 4-step checkout (Bus & seats > Traveller details > Review & pay >
 * Confirmation). Checkout completes by sending a prefilled WhatsApp message.
 * Nothing is stored or transmitted by this script other than opening wa.me.
 */
(function () {
    'use strict';

    var FARE_DATE = '25 Nov 2026';
    var INITIAL_LIMIT = 9;

    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function icon(name) {
        return '<svg class="glb-i" aria-hidden="true" focusable="false"><use href="#glb-i-' + name + '"></use></svg>';
    }
    function titleCase(value) {
        return String(value || '').toLowerCase().replace(/(^|[\s(-])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); });
    }
    function money(n) { return 'KSh ' + Number(n).toLocaleString('en-KE'); }
    function parseDate(iso) { return new Date(String(iso) + 'T00:00:00'); }
    function fmtDate(iso, withYear) {
        var d = parseDate(iso);
        if (isNaN(d.getTime())) return '';
        try {
            return d.toLocaleDateString('en-KE', { weekday: 'short', day: 'numeric', month: 'short', year: withYear ? 'numeric' : undefined });
        } catch (e) { return iso; }
    }
    function addDays(iso, n) {
        var d = parseDate(iso);
        d.setDate(d.getDate() + n);
        var m = d.getMonth() + 1, day = d.getDate();
        return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (day < 10 ? '0' : '') + day;
    }
    function validPhone(phone) {
        var digits = String(phone || '').replace(/\D/g, '');
        return digits.length >= 9 && digits.length <= 15;
    }
    function waLink(number, text) {
        return 'https://wa.me/' + number + '?text=' + encodeURIComponent(text);
    }

    function initGreenlineBooking(site) {
        var data = window.greenlineBooking || {};
        var routes = Array.isArray(data.routes) ? data.routes : [];
        var today = data.today || '';
        var maxPax = Number(data.maxPassengers) || 20;
        var whatsapp = String(site.getAttribute('data-glb-whatsapp') || data.whatsapp || '').replace(/\D/g, '');
        var $ = function (sel) { return site.querySelector(sel); };

        // Full-bleed, like a normal website: the page always matches the visible browser width.
        // We measure where the theme places us, offset to the exact left edge, then verify the
        // document does not scroll sideways. Re-run whenever the page, scrollbar or window changes.
        var root = document.documentElement;
        root.classList.add('glb-has-site');
        var fitting = false;
        function fitWidth() {
            if (fitting) return;
            fitting = true;
            try {
                var vw = root.clientWidth;
                if (!vw) return;
                site.style.marginLeft = '0px';
                site.style.width = 'auto';
                site.style.maxWidth = 'none';
                var left = site.getBoundingClientRect().left;
                site.style.marginLeft = (-left) + 'px';
                site.style.width = vw + 'px';
                var again = site.getBoundingClientRect().left; // residual offset (transforms, rounding)
                if (Math.abs(again) > 0.5) site.style.marginLeft = (-left - again) + 'px';
                var over = root.scrollWidth - root.clientWidth; // anything still pushing the page wider
                if (over > 0 && over < 80) site.style.width = (vw - over) + 'px';
            } finally {
                fitting = false;
            }
        }
        var fitQueued = false;
        function queueFit() {
            if (fitQueued) return;
            fitQueued = true;
            window.requestAnimationFrame(function () { fitQueued = false; fitWidth(); });
        }
        fitWidth();
        window.addEventListener('resize', queueFit);
        window.addEventListener('orientationchange', queueFit);
        window.addEventListener('load', queueFit);
        if (window.visualViewport) window.visualViewport.addEventListener('resize', queueFit);
        window.setTimeout(queueFit, 300);
        window.setTimeout(queueFit, 1200);
        if (window.ResizeObserver) {
            // The <html> box changes width when a vertical scrollbar appears or disappears
            // (late-loading theme content, opening the checkout), even if our container does not.
            var ro = new ResizeObserver(queueFit);
            ro.observe(root);
            if (site.parentNode) ro.observe(site.parentNode);
        }
        var $$ = function (sel, root) { return Array.prototype.slice.call((root || site).querySelectorAll(sel)); };

        /* ------------------------------------------------------------------
         * Search + route list
         * ---------------------------------------------------------------- */
        var cards = $$('[data-glb-route]');
        var grid = $('#glb-route-grid');
        var searchForm = $('#glb-search');
        var originSelect = $('#glb-search-origin');
        var destinationSelect = $('#glb-search-destination');
        var dateSearch = $('#glb-search-date');
        var paxSearch = $('#glb-search-pax');
        var searchError = $('#glb-search-error');
        var routeSearch = $('#glb-route-filter');
        var chips = $$('[data-glb-filter]');
        var sortSelect = $('#glb-sort');
        var noRoutes = $('#glb-no-routes');
        var resultsNote = $('#glb-results-note');
        var moreWrap = $('#glb-more');
        var summary = $('#glb-summary');
        var summaryText = $('#glb-summary-text');
        var allDestinations = $$('option', destinationSelect).map(function (o) { return { value: o.value, el: o }; });
        var filters = { origin: '', destination: '', kind: '', query: '', cls: '', toNairobi: false };
        var expanded = false;
        var searchSummary = null;

        function normalize(v) { return String(v || '').trim().toLocaleLowerCase(); }
        function passengerRoutes() { return routes.filter(function (r) { return r.kind !== 'parcel'; }); }

        function refreshDestinations() {
            var origin = originSelect.value;
            var valid = {};
            passengerRoutes().forEach(function (r) { if (!origin || r.from === origin) valid[r.to] = true; });
            allDestinations.forEach(function (d) {
                if (!d.value) return;
                var ok = !!valid[d.value] && d.value !== origin;
                d.el.disabled = !ok;
                d.el.hidden = !ok;
            });
            if (destinationSelect.value && !valid[destinationSelect.value]) destinationSelect.value = '';
        }

        function hasActiveFilter() {
            return !!(filters.origin || filters.destination || filters.kind || filters.query || filters.cls || filters.toNairobi);
        }

        function sortCards() {
            var mode = sortSelect ? sortSelect.value : 'default';
            var sorted = cards.slice().sort(function (a, b) {
                if (mode === 'fare') {
                    var fa = Number(a.getAttribute('data-glb-fare')) || 1e9;
                    var fb = Number(b.getAttribute('data-glb-fare')) || 1e9;
                    if (fa !== fb) return fa - fb;
                } else if (mode === 'az') {
                    var na = a.getAttribute('data-glb-from') + a.getAttribute('data-glb-to');
                    var nb = b.getAttribute('data-glb-from') + b.getAttribute('data-glb-to');
                    if (na !== nb) return na < nb ? -1 : 1;
                }
                return Number(a.getAttribute('data-glb-order')) - Number(b.getAttribute('data-glb-order'));
            });
            sorted.forEach(function (c) { grid.appendChild(c); });
        }

        function updateAskLink() {
            var link = $('#glb-ask-link');
            var text = $('#glb-no-routes-text');
            var msg;
            if (filters.origin || filters.destination) {
                var f = filters.origin ? titleCase(filters.origin) : 'anywhere';
                var t = filters.destination ? titleCase(filters.destination) : 'anywhere';
                msg = 'Hello Greenline, I would like to travel from ' + f + ' to ' + t
                    + (dateSearch.value ? ' on ' + fmtDate(dateSearch.value, true) : '')
                    + '. Do you have a service on this route?';
                text.textContent = 'We could not find a listed service from ' + f + ' to ' + t + '. Our team may still be able to help.';
            } else {
                msg = 'Hello Greenline, I could not find the route I need' + (filters.query ? ' ("' + filters.query + '")' : '') + '. Can you help?';
                text.textContent = 'Try a different town, or ask our team — they may have another service.';
            }
            link.setAttribute('href', waLink(whatsapp, msg));
        }

        function applyFilters() {
            var matches = [];
            cards.forEach(function (card) {
                var from = card.getAttribute('data-glb-from') || '';
                var to = card.getAttribute('data-glb-to') || '';
                var kind = card.getAttribute('data-glb-kind') || 'passenger';
                var name = card.getAttribute('data-glb-name') || '';
                var cls = card.getAttribute('data-glb-class') || '';
                var kindOk = filters.kind === 'parcel'
                    ? kind === 'parcel'
                    : (kind !== 'parcel' || filters.query.indexOf('parcel') !== -1);
                var ok = kindOk
                    && (!filters.origin || from === filters.origin)
                    && (!filters.destination || to === filters.destination)
                    && (!filters.toNairobi || to === 'NAIROBI')
                    && (!filters.cls || cls === filters.cls)
                    && (!filters.query || name.indexOf(filters.query) !== -1);
                if (ok) matches.push(card);
                card.hidden = true;
            });
            sortCards();
            var limited = !hasActiveFilter() && !expanded && matches.length > INITIAL_LIMIT;
            var shown = limited ? INITIAL_LIMIT : matches.length;
            var ordered = cards.filter(function (c) { return matches.indexOf(c) !== -1; });
            ordered.forEach(function (c, i) { c.hidden = i >= shown; });

            noRoutes.hidden = matches.length > 0;
            moreWrap.hidden = !limited;
            if (limited) $('#glb-show-more').textContent = 'Show all ' + matches.length + ' routes';
            resultsNote.textContent = matches.length
                ? (limited ? 'Showing ' + shown + ' of ' + matches.length + ' routes' : matches.length + (matches.length === 1 ? ' route' : ' routes') + ' found')
                : '';
            if (!matches.length) updateAskLink();
        }

        function renderSummary() {
            if (!searchSummary) { summary.hidden = true; return; }
            var s = searchSummary;
            var parts = '<b>' + esc(s.origin ? titleCase(s.origin) : 'Anywhere') + ' ' + icon('arrow') + ' ' + esc(s.destination ? titleCase(s.destination) : 'Anywhere') + '</b>';
            parts += '<span>' + icon('calendar') + esc(fmtDate(s.date, false)) + '</span>';
            parts += '<span>' + icon('user') + esc(s.pax) + (Number(s.pax) === 1 ? ' passenger' : ' passengers') + '</span>';
            summaryText.innerHTML = parts;
            summary.hidden = false;
        }

        function setActiveChip(clicked) {
            chips.forEach(function (chip) { chip.classList.toggle('is-active', chip === clicked); });
        }

        function syncUrl() {
            if (!window.history || !window.history.replaceState || !window.URLSearchParams) return;
            try {
                var url = new URL(window.location.href);
                ['glb_from', 'glb_to', 'glb_date', 'glb_pax'].forEach(function (k) { url.searchParams.delete(k); });
                if (searchSummary) {
                    if (searchSummary.origin) url.searchParams.set('glb_from', searchSummary.origin);
                    if (searchSummary.destination) url.searchParams.set('glb_to', searchSummary.destination);
                    url.searchParams.set('glb_date', searchSummary.date);
                    url.searchParams.set('glb_pax', searchSummary.pax);
                }
                window.history.replaceState(null, '', url.toString());
            } catch (e) { /* non-critical */ }
        }

        function showSearchError(msg) {
            searchError.textContent = msg;
            searchError.hidden = !msg;
        }

        function runSearch(scroll) {
            showSearchError('');
            var origin = originSelect.value, destination = destinationSelect.value;
            var date = dateSearch.value;
            if (origin && destination && origin === destination) {
                showSearchError('Departure and destination cannot be the same.');
                return;
            }
            if (!date || isNaN(parseDate(date).getTime()) || (today && parseDate(date) < parseDate(today))) {
                showSearchError('Please choose a travel date from today onwards.');
                dateSearch.focus();
                return;
            }
            filters = { origin: origin, destination: destination, kind: '', query: '', cls: '', toNairobi: false };
            routeSearch.value = '';
            expanded = false;
            searchSummary = { origin: origin, destination: destination, date: date, pax: paxSearch.value || '1' };
            setActiveChip(null);
            renderSummary();
            syncUrl();
            applyFilters();
            if (scroll) site.querySelector('#glb-routes').scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        function resetFilters() {
            filters = { origin: '', destination: '', kind: '', query: '', cls: '', toNairobi: false };
            expanded = false;
            searchSummary = null;
            routeSearch.value = '';
            originSelect.value = '';
            destinationSelect.value = '';
            refreshDestinations();
            setActiveChip(chips[0]);
            renderSummary();
            syncUrl();
            applyFilters();
        }

        // Steppers (shared by search and checkout)
        function bindStepper(wrap) {
            var input = wrap.querySelector('input');
            var minus = wrap.querySelector('[data-glb-step="-1"]');
            var plus = wrap.querySelector('[data-glb-step="1"]');
            function clamp() {
                var v = parseInt(input.value, 10);
                if (isNaN(v) || v < 1) v = 1;
                if (v > maxPax) v = maxPax;
                input.value = String(v);
                minus.disabled = v <= 1;
                plus.disabled = v >= maxPax;
            }
            [minus, plus].forEach(function (b) {
                b.addEventListener('click', function () {
                    input.value = String((parseInt(input.value, 10) || 1) + Number(b.getAttribute('data-glb-step')));
                    clamp();
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                });
            });
            input.addEventListener('change', clamp);
            clamp();
        }
        $$('[data-glb-stepper]').forEach(bindStepper);

        // Quick dates
        var quickDates = $$('[data-glb-date-offset]');
        function syncQuickDates() {
            quickDates.forEach(function (b) {
                var iso = addDays(today, Number(b.getAttribute('data-glb-date-offset')));
                b.classList.toggle('is-active', dateSearch.value === iso);
            });
        }
        var plus2 = $('#glb-date-plus2');
        if (plus2 && today) plus2.textContent = fmtDate(addDays(today, 2), false);
        quickDates.forEach(function (b) {
            b.addEventListener('click', function () {
                dateSearch.value = addDays(today, Number(b.getAttribute('data-glb-date-offset')));
                syncQuickDates();
            });
        });
        dateSearch.addEventListener('change', syncQuickDates);
        syncQuickDates();

        originSelect.addEventListener('change', refreshDestinations);
        $('.glb-swap').addEventListener('click', function () {
            var btn = this;
            var from = originSelect.value;
            originSelect.value = destinationSelect.value;
            refreshDestinations();
            destinationSelect.value = from;
            btn.classList.toggle('is-spin');
        });
        $$('[data-glb-quick-from]').forEach(function (b) {
            b.addEventListener('click', function () {
                originSelect.value = b.getAttribute('data-glb-quick-from');
                refreshDestinations();
                destinationSelect.value = b.getAttribute('data-glb-quick-to');
                runSearch(true);
            });
        });
        searchForm.addEventListener('submit', function (e) { e.preventDefault(); runSearch(true); });

        routeSearch.addEventListener('input', function () {
            filters = { origin: '', destination: '', kind: '', query: normalize(routeSearch.value), cls: '', toNairobi: false };
            searchSummary = null;
            originSelect.value = '';
            destinationSelect.value = '';
            refreshDestinations();
            setActiveChip(filters.query ? null : chips[0]);
            renderSummary();
            applyFilters();
        });

        chips.forEach(function (chip) {
            chip.addEventListener('click', function () {
                var f = chip.getAttribute('data-glb-filter');
                filters = {
                    origin: f === 'all' ? '' : f,
                    destination: '',
                    kind: chip.getAttribute('data-glb-kind') || '',
                    query: '',
                    cls: chip.getAttribute('data-glb-class') || '',
                    toNairobi: chip.getAttribute('data-glb-to-nairobi') === '1'
                };
                expanded = false;
                searchSummary = null;
                routeSearch.value = '';
                originSelect.value = '';
                destinationSelect.value = '';
                refreshDestinations();
                setActiveChip(chip);
                renderSummary();
                syncUrl();
                applyFilters();
            });
        });
        sortSelect.addEventListener('change', applyFilters);
        $('#glb-show-more').addEventListener('click', function () { expanded = true; applyFilters(); });
        $('#glb-clear-filters').addEventListener('click', resetFilters);
        $('#glb-summary-clear').addEventListener('click', resetFilters);

        /* ------------------------------------------------------------------
         * Checkout
         * ---------------------------------------------------------------- */
        var modal = $('#glb-booking-modal');
        var panel = $('#glb-checkout');
        var form = $('#glb-booking-form');
        var scroller = $('#glb-co-scroll');
        var nextBtn = $('#glb-co-next');
        var backBtn = $('#glb-co-back');
        var foot = $('#glb-co-foot');
        var stepNav = $$('[data-glb-stepnav]');
        var steps = $$('[data-glb-step]', form).filter(function (el) { return el.tagName === 'SECTION'; });
        var bookingDate = $('#glb-booking-date');
        var bookingPax = $('#glb-booking-pax');
        var travEl = $('#glb-travellers');
        var co = { route: null, idx: -1, step: 1, ref: '', trav: [], seats: [], message: '', url: '' };
        var seatMap = $('#glb-seatmap');
        var seatCount = $('#glb-seat-count');
        var seatChips = $('#glb-seat-chips');
        var seatHint = $('#glb-seat-hint span');
        var seatLayout = data.seatLayout || { rows: 13, left: 2, right: 2 };
        var SEAT_HINT = seatHint ? seatHint.textContent : '';
        var lastTrigger = null;

        function radio(name) {
            var el = form.querySelector('input[name="' + name + '"]:checked');
            return el ? el.value : '';
        }
        function setRadio(name, value) {
            var el = form.querySelector('input[name="' + name + '"][value="' + value + '"]');
            if (el) el.checked = true;
        }
        function field(name) {
            var el = form.elements[name];
            return el && el.value ? String(el.value).trim() : '';
        }
        function paxCount() {
            var n = parseInt(bookingPax.value, 10);
            return isNaN(n) ? 1 : Math.max(1, Math.min(maxPax, n));
        }

        function syncTravellers() {
            $$('[data-glb-trav]', travEl).forEach(function (row) {
                var i = Number(row.getAttribute('data-glb-trav'));
                co.trav[i] = {
                    name: row.querySelector('[data-glb-trav-name]').value.trim(),
                    id: row.querySelector('[data-glb-trav-id]').value.trim()
                };
            });
        }

        function renderTravellers() {
            var n = paxCount();
            var cls = radio('service_class');
            var baseTag = cls && cls !== 'Any available' ? cls : (co.route && co.route['class']) || 'Seat to be assigned';
            var html = '';
            for (var i = 0; i < n; i++) {
                var t = co.trav[i] || { name: '', id: '' };
                var tag = co.seats[i] ? 'Seat ' + co.seats[i] + ' \u00b7 ' + baseTag : baseTag;
                html += '<div class="glb-card glb-trav" data-glb-trav="' + i + '">'
                    + '<div class="glb-trav-head"><span class="glb-trav-num">' + (i + 1) + '</span><h4>Traveller ' + (i + 1) + (i === 0 && n > 1 ? ' (lead)' : '') + '</h4>'
                    + '<span class="glb-trav-tag">' + icon('seat') + esc(tag) + '</span></div>'
                    + '<div class="glb-form-row">'
                    + '<label class="glb-field"><span>Full name <b>*</b></span><input type="text" data-glb-trav-name autocomplete="' + (i === 0 ? 'name' : 'off') + '" placeholder="As on ID" value="' + esc(t.name) + '"></label>'
                    + '<label class="glb-field"><span>ID / Passport no. <small>(optional)</small></span><input type="text" data-glb-trav-id inputmode="text" autocomplete="off" placeholder="e.g. 12345678" value="' + esc(t.id) + '"></label>'
                    + '</div></div>';
            }
            travEl.innerHTML = html;
        }

        function fareFor(route, cls) {
            if (!route || !route.fare) return null;
            if (route['class'] && cls && cls !== 'Any available' && cls !== route['class']) return null;
            return Number(route.fare);
        }

        function snapshot() {
            var cls = radio('service_class') || 'Any available';
            var n = paxCount();
            var fare = fareFor(co.route, cls);
            return {
                date: bookingDate.value,
                pax: n,
                cls: cls,
                time: radio('departure_time') || 'Any available',
                seats: co.seats.slice(0, n),
                pickup: field('pickup_point'),
                dropoff: field('dropoff_point'),
                phone: field('phone'),
                note: field('note'),
                fare: fare,
                total: fare ? fare * n : null
            };
        }

        function updateSummaries() {
            if (!co.route) return;
            var v = snapshot();
            var from = titleCase(co.route.from), to = titleCase(co.route.to);
            var classLabel = v.cls !== 'Any available' ? v.cls : (co.route['class'] || 'Any available class');
            $('#glb-co-from').textContent = from;
            $('#glb-co-to').textContent = to;
            $('#glb-fs-route').textContent = from + ' → ' + to;
            $('#glb-fs-date').textContent = fmtDate(v.date, true);
            var lines = v.fare
                ? '<div class="glb-sum-line"><span>' + esc(classLabel) + ' &middot; ' + v.pax + ' &times; ' + esc(money(v.fare)) + '</span><span>' + esc(money(v.total)) + '</span></div>'
                : '<div class="glb-sum-line"><span>' + v.pax + (v.pax === 1 ? ' seat' : ' seats') + ' &middot; ' + esc(classLabel) + '</span><span>Fare TBC</span></div>';
            $('#glb-fs-lines').innerHTML = lines;
            $('#glb-fs-total').textContent = v.total ? money(v.total) : 'To be confirmed';
            $('#glb-fs-note').textContent = v.fare
                ? 'Estimate from Greenline’s ticket search on ' + FARE_DATE + '. Greenline confirms the final fare on WhatsApp.'
                : 'Greenline will confirm the current fare for this journey on WhatsApp.';
            $('#glb-foot-total').textContent = v.total ? money(v.total) : 'Fare TBC';
            $('#glb-trip-sub').textContent = 'One way · ' + v.pax + (v.pax === 1 ? ' traveller' : ' travellers');
            $('#glb-trip-class').textContent = classLabel + (v.seats.length ? ' \u00b7 Seat' + (v.seats.length > 1 ? 's ' : ' ') + v.seats.join(', ') : '');
            $('#glb-trip-time-from').textContent = v.time === 'Any available' ? 'Any time' : v.time;
            $('#glb-trip-city-from').textContent = from;
            $('#glb-trip-city-to').textContent = to;
            $('#glb-trip-date-from').textContent = fmtDate(v.date, false);
            $('#glb-trip-date-to').textContent = fmtDate(v.date, false);
        }

        function unavailableSet() {
            var key = (co.route ? co.route.name : '') + '|' + bookingDate.value;
            var list = (data.unavailable && data.unavailable[key]) || [];
            var set = {};
            list.forEach(function (n) { set[String(n)] = true; });
            return set;
        }

        function renderSeatMap() {
            if (!seatMap) return;
            var n = paxCount();
            var taken = unavailableSet();
            co.seats = co.seats.filter(function (x) { return !taken[x]; }).slice(0, n);
            var per = seatLayout.left + seatLayout.right;
            var html = '<div class="glb-seat-grid" style="grid-template-columns:repeat(' + seatLayout.left + ',minmax(0,1fr))'
                + (seatLayout.right ? ' 30px repeat(' + seatLayout.right + ',minmax(0,1fr))' : '') + '">';
            for (var r = 0; r < seatLayout.rows; r++) {
                for (var c = 0; c < per; c++) {
                    if (c === seatLayout.left && seatLayout.right) html += '<span class="glb-seat-aisle" aria-hidden="true"></span>';
                    var num = String(r * per + c + 1);
                    var pos = (c === 0 || c === per - 1) ? 'window' : ((c === seatLayout.left - 1 || c === seatLayout.left) ? 'aisle' : '');
                    var sel = co.seats.indexOf(num) !== -1;
                    var isTaken = !!taken[num];
                    html += '<button type="button" class="glb-seat' + (sel ? ' is-selected' : '') + (isTaken ? ' is-taken' : '')
                        + '" data-seat="' + num + '" aria-pressed="' + (sel ? 'true' : 'false') + '"'
                        + (isTaken ? ' disabled' : '') + ' aria-label="Seat ' + num + (pos ? ', ' + pos : '') + (isTaken ? ', taken' : '') + '">' + num + '</button>';
                }
            }
            seatMap.innerHTML = html + '</div>';
            seatCount.textContent = co.seats.length + ' of ' + n + ' selected';
            seatChips.innerHTML = co.seats.map(function (s, i) {
                return '<span class="glb-seat-chip">' + (n > 1 ? 'Traveller ' + (i + 1) + ': ' : '') + 'Seat ' + esc(s)
                    + '<button type="button" data-glb-unseat="' + esc(s) + '" aria-label="Remove seat ' + esc(s) + '">&times;</button></span>';
            }).join('');
        }

        function toggleSeat(num) {
            var i = co.seats.indexOf(num);
            if (i !== -1) {
                co.seats.splice(i, 1);
                if (seatHint) seatHint.textContent = SEAT_HINT;
            } else if (co.seats.length >= paxCount()) {
                if (seatHint) seatHint.textContent = 'You have picked all ' + paxCount() + (paxCount() === 1 ? ' seat' : ' seats') + '. Tap a selected seat to change it, or add a passenger.';
                return;
            } else {
                co.seats.push(num);
                if (seatHint) seatHint.textContent = SEAT_HINT;
            }
            renderSeatMap();
            updateSummaries();
        }

        function setError(step, msg) {
            var el = form.querySelector('[data-glb-error="' + step + '"]');
            if (!el) return;
            el.textContent = msg || '';
            el.hidden = !msg;
        }

        function validate(step) {
            setError(step, '');
            var v = snapshot();
            if (step === 1) {
                var d = parseDate(v.date);
                if (!v.date || isNaN(d.getTime()) || (today && d < parseDate(today))) {
                    setError(1, 'Please choose a travel date from today onwards.');
                    bookingDate.focus();
                    return false;
                }
                if (!(v.pax >= 1 && v.pax <= maxPax)) {
                    setError(1, 'Passengers must be between 1 and ' + maxPax + '.');
                    return false;
                }
            }
            if (step === 2) {
                syncTravellers();
                for (var i = 0; i < v.pax; i++) {
                    var t = co.trav[i];
                    if (!t || t.name.length < 2) {
                        setError(2, 'Please enter the full name for traveller ' + (i + 1) + '.');
                        var input = travEl.querySelector('[data-glb-trav="' + i + '"] [data-glb-trav-name]');
                        if (input) input.focus();
                        return false;
                    }
                }
                if (!validPhone(v.phone)) {
                    setError(2, 'Please enter a valid phone number we can reach on WhatsApp.');
                    $('#glb-contact-phone').focus();
                    return false;
                }
            }
            if (step === 3) {
                if (!$('#glb-agree').checked) {
                    setError(3, 'Please tick the box to confirm you understand this is a request.');
                    return false;
                }
                if (!whatsapp) {
                    setError(3, 'WhatsApp is not configured. Please call Greenline on ' + phoneDisplay() + '.');
                    return false;
                }
            }
            return true;
        }

        function routeLabel() { return titleCase(co.route.name).replace(/\s*-\s*/g, ' \u2013 '); }

        function phoneDisplay() {
            var d = String(data.phone || '').replace(/\D/g, '');
            return d.indexOf('254') === 0 ? '+254 ' + d.substr(3, 3) + ' ' + d.substr(6, 3) + ' ' + d.substr(9) : (d ? '+' + d : 'the number on this page');
        }

        function row(label, value) {
            return value ? '<div class="glb-rev-row"><span>' + esc(label) + '</span><span>' + esc(value) + '</span></div>' : '';
        }

        function reviewHtml() {
            var v = snapshot();
            syncTravellers();
            var trips = row('Route', routeLabel()) + row('Date', fmtDate(v.date, true)) + row('Passengers', String(v.pax))
                + row('Class', v.cls) + row('Departure', v.time) + row('Seats requested', v.seats.length ? v.seats.join(', ') + (v.seats.length < v.pax ? ' (rest assigned by Greenline)' : '') : 'Assigned by Greenline')
                + row('Pickup', v.pickup) + row('Drop-off', v.dropoff);
            var people = '';
            for (var i = 0; i < v.pax; i++) {
                var t = co.trav[i] || { name: '', id: '' };
                people += row('Traveller ' + (i + 1), t.name + (t.id ? ' · ID ' + t.id : ''));
            }
            return '<div class="glb-rev-block"><div class="glb-rev-head"><h4>Trip</h4><button type="button" class="glb-link" data-glb-goto="1">Edit</button></div>' + trips + '</div>'
                + '<div class="glb-rev-block"><div class="glb-rev-head"><h4>Travellers</h4><button type="button" class="glb-link" data-glb-goto="2">Edit</button></div>' + people + '</div>'
                + '<div class="glb-rev-block"><div class="glb-rev-head"><h4>Contact</h4><button type="button" class="glb-link" data-glb-goto="2">Edit</button></div>'
                + row('Phone', v.phone) + row('Note', v.note) + '</div>'
                + '<div class="glb-rev-block">' + row('Estimated total', v.total ? money(v.total) : 'Confirmed by Greenline') + '</div>';
        }

        function setNext(step) {
            if (step === 3) {
                nextBtn.className = 'glb-btn-primary is-wa';
                nextBtn.innerHTML = icon('chat') + ' <span>Send on WhatsApp</span>';
            } else {
                nextBtn.className = 'glb-btn-primary';
                nextBtn.innerHTML = '<span>' + (step === 2 ? 'Review & pay' : 'Continue') + '</span> ' + icon('arrow');
            }
        }

        function goStep(n, noFocus) {
            if (n === 1) renderSeatMap();
            if (n === 2) renderTravellers();
            if (n === 3) $('#glb-review').innerHTML = reviewHtml();
            co.step = n;
            panel.setAttribute('data-step', String(n));
            steps.forEach(function (s) { s.hidden = Number(s.getAttribute('data-glb-step')) !== n; });
            stepNav.forEach(function (li) {
                var i = Number(li.getAttribute('data-glb-stepnav'));
                li.classList.toggle('is-done', i < n || n === 4);
                li.classList.toggle('is-current', i === n);
                li.querySelector('button').disabled = !(i < n && n < 4);
                if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
            });
            foot.hidden = n === 4;
            setNext(n);
            updateSummaries();
            scroller.scrollTop = 0;
            if (!noFocus) {
                var title = form.querySelector('[data-glb-step="' + n + '"] .glb-step-title');
                if (title) title.focus({ preventScroll: true });
            }
        }

        function newRef() {
            var chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', s = '';
            for (var i = 0; i < 4; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
            var d = String(today || '').replace(/-/g, '').slice(2) || '000000';
            return 'GL-' + d + '-' + s;
        }

        function buildMessage(v) {
            var r = co.route;
            var lines = [
                '*GREENLINE - BUS BOOKING REQUEST*',
                '*Ref:* ' + co.ref,
                '',
                '*Route:* ' + r.name,
                '*Travel date:* ' + fmtDate(v.date, true),
                '*Passengers:* ' + v.pax,
                '*Service class:* ' + v.cls,
                '*Preferred departure:* ' + v.time,
                '*Seats requested:* ' + (v.seats.length ? v.seats.join(', ') + ' (subject to availability)' : 'None - please assign')
            ];
            if (v.pickup) lines.push('*Pickup point:* ' + v.pickup);
            if (v.dropoff) lines.push('*Drop-off point:* ' + v.dropoff);
            lines.push('', '*Travellers*');
            for (var i = 0; i < v.pax; i++) {
                var t = co.trav[i] || { name: '', id: '' };
                lines.push((i + 1) + '. ' + t.name + (t.id ? ' (ID: ' + t.id + ')' : '') + (v.seats[i] ? ' - Seat ' + v.seats[i] : ''));
            }
            lines.push('', '*Contact phone:* ' + v.phone);
            if (v.fare) {
                lines.push('', '*Fare seen on website (' + FARE_DATE + '):* ' + money(v.fare) + ' x ' + v.pax + ' = ' + money(v.total)
                    + (r['class'] ? ' (' + r['class'] + ')' : '') + ' - please confirm the current fare and seats.');
            } else {
                lines.push('', 'Please confirm the current fare and seat availability for this journey.');
            }
            if (v.note) lines.push('', '*Additional request:* ' + v.note);
            lines.push('', 'Please share payment instructions once the booking is confirmed.');
            return lines.join('\n');
        }

        function submitRequest() {
            var v = snapshot();
            syncTravellers();
            co.ref = newRef();
            co.message = buildMessage(v);
            co.url = waLink(whatsapp, co.message);
            var w = window.open(co.url, '_blank');
            if (w) { try { w.opener = null; } catch (e) { /* ignore */ } }
            $('#glb-ref').textContent = co.ref;
            $('#glb-done-wa').setAttribute('href', co.url);
            $('#glb-done-summary').innerHTML =
                row('Route', routeLabel()) + row('Date', fmtDate(v.date, true)) + row('Passengers', String(v.pax))
                + row('Seats requested', v.seats.length ? v.seats.join(', ') : 'Assigned by Greenline') + row('Lead traveller', (co.trav[0] || {}).name) + row('Contact', v.phone)
                + row('Estimated total', v.total ? money(v.total) : 'Confirmed by Greenline');
            $('#glb-copy-label').textContent = 'Copy booking details';
            goStep(4);
        }

        function onNext() {
            if (co.step === 4) return;
            if (!validate(co.step)) return;
            if (co.step === 3) { submitRequest(); return; }
            goStep(co.step + 1);
        }

        function openCheckout(index, trigger) {
            var route = routes[Number(index)];
            if (!route || route.kind === 'parcel') return;
            lastTrigger = trigger;
            if (co.idx !== Number(index) || co.step === 4) { co.trav = []; }
            co.route = route;
            co.idx = Number(index);
            $('#glb-booking-route').value = String(index);
            bookingDate.value = dateSearch.value || today;
            bookingPax.value = paxSearch.value || '1';
            bookingPax.dispatchEvent(new Event('change'));
            setRadio('service_class', route['class'] === 'Executive' || route['class'] === 'Regular' ? route['class'] : 'Any available');
            setRadio('departure_time', 'Any available');
            co.seats = [];
            $('#glb-agree').checked = false;
            [1, 2, 3].forEach(function (n) { setError(n, ''); });
            goStep(1, true);
            modal.classList.add('is-open');
            modal.setAttribute('aria-hidden', 'false');
            document.body.classList.add('glb-modal-open');
            window.setTimeout(function () { var t = $('#glb-s1-title'); if (t) t.focus({ preventScroll: true }); }, 30);
        }

        function closeCheckout() {
            modal.classList.remove('is-open');
            modal.setAttribute('aria-hidden', 'true');
            document.body.classList.remove('glb-modal-open');
            if (lastTrigger && lastTrigger.focus) lastTrigger.focus();
        }

        function copyText(text, done) {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
            } else { fallbackCopy(text, done); }
        }
        function fallbackCopy(text, done) {
            var ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ }
            document.body.removeChild(ta);
        }

        // Events
        $$('[data-glb-book]').forEach(function (b) {
            b.addEventListener('click', function () { openCheckout(b.getAttribute('data-glb-book'), b); });
        });
        $$('[data-glb-close]', modal).forEach(function (b) { b.addEventListener('click', closeCheckout); });
        nextBtn.addEventListener('click', onNext);
        form.addEventListener('submit', function (e) { e.preventDefault(); onNext(); });
        backBtn.addEventListener('click', function () {
            if (co.step === 1 || co.step === 4) closeCheckout(); else goStep(co.step - 1);
        });
        stepNav.forEach(function (li) {
            li.querySelector('button').addEventListener('click', function () {
                var i = Number(li.getAttribute('data-glb-stepnav'));
                if (i < co.step && co.step < 4) { if (co.step === 2) syncTravellers(); goStep(i); }
            });
        });
        $('#glb-trip-change').addEventListener('click', function () { if (co.step === 2) syncTravellers(); goStep(1); });
        form.addEventListener('click', function (e) {
            var t = e.target.closest ? e.target.closest('[data-glb-goto]') : null;
            if (t) { if (co.step === 2) syncTravellers(); goStep(Number(t.getAttribute('data-glb-goto'))); }
        });
        form.addEventListener('input', function (e) {
            if (e.target === bookingPax && co.step === 1) { syncTravellers(); renderSeatMap(); }
            updateSummaries();
        });
        form.addEventListener('change', function (e) {
            if (e.target === bookingDate && co.step === 1) renderSeatMap();
            updateSummaries();
        });
        seatMap.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-seat]') : null;
            if (b && !b.disabled) toggleSeat(b.getAttribute('data-seat'));
        });
        seatChips.addEventListener('click', function (e) {
            var b = e.target.closest ? e.target.closest('[data-glb-unseat]') : null;
            if (b) toggleSeat(b.getAttribute('data-glb-unseat'));
        });
        $('#glb-copy').addEventListener('click', function () {
            copyText(co.message, function () {
                $('#glb-copy-label').textContent = 'Copied ✓';
                window.setTimeout(function () { $('#glb-copy-label').textContent = 'Copy booking details'; }, 2200);
            });
        });
        $('#glb-new').addEventListener('click', function () {
            co.trav = [];
            closeCheckout();
            $('#glb-search').scrollIntoView({ behavior: 'smooth', block: 'start' });
        });

        document.addEventListener('keydown', function (e) {
            if (!modal.classList.contains('is-open')) return;
            if (e.key === 'Escape') { closeCheckout(); return; }
            if (e.key === 'Tab') {
                var focusable = $$('button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], summary', panel)
                    .filter(function (el) { return el.offsetParent !== null; });
                if (!focusable.length) return;
                var first = focusable[0], last = focusable[focusable.length - 1];
                if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
        });

        /* Mobile sticky bar: hide while the search card or footer is on screen */
        var bar = $('#glb-mobile-bar');
        if (bar && 'IntersectionObserver' in window) {
            var visible = {};
            var io = new IntersectionObserver(function (entries) {
                entries.forEach(function (en) { visible[en.target.id || en.target.className] = en.isIntersecting; });
                var any = Object.keys(visible).some(function (k) { return visible[k]; });
                bar.classList.toggle('is-hidden', any);
            }, { threshold: 0.15 });
            io.observe(searchForm);
            var footer = $('.glb-footer');
            if (footer) io.observe(footer);
        }

        /* Init: restore a bookmarked search from the URL, otherwise default view */
        refreshDestinations();
        setActiveChip(chips[0]);
        try {
            var qs = new URLSearchParams(window.location.search);
            var qf = qs.get('glb_from'), qt = qs.get('glb_to'), qd = qs.get('glb_date'), qp = parseInt(qs.get('glb_pax'), 10);
            if (qf || qt) {
                originSelect.value = qf || '';
                refreshDestinations();
                destinationSelect.value = qt || '';
            }
            if (qd && (!today || parseDate(qd) >= parseDate(today))) dateSearch.value = qd;
            if (qp >= 1 && qp <= maxPax) { paxSearch.value = String(qp); paxSearch.dispatchEvent(new Event('change')); }
            syncQuickDates();
            if (qf || qt) { runSearch(false); return; }
        } catch (e) { /* ignore malformed params */ }
        applyFilters();
    }

    document.addEventListener('DOMContentLoaded', function () {
        document.querySelectorAll('.glb-site').forEach(initGreenlineBooking);
    });
}());
