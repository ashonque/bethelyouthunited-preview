/* Who may do what, who is logged in, and the "Editor control" page for admins.
 *
 * Everything is kept in small private files (RecapStore.team):
 *   access.json          { n, people: { check value: { role } }, out: { login: time } }, changed on this page only
 *   online/<login>.json  one per open editor tab; its owner touches it every few minutes and deletes it when leaving
 *   people/<check>.json  the name and ID number a person used last
 * Every open tab reads access.json a few times a minute. That is how a changed right or a remote logout arrives.
 *
 * Exports window.Team { role, check, leave }. Sends 'byu-role' when the right changes and
 * 'byu-logged-out' { message } when an admin ended this login.
 */
(function () {
    'use strict';

    var LOOK_MS = 15000;
    var HIDDEN_LOOK_MS = 55000;     /* browsers slow down tabs in the background anyway */
    var BEAT_MS = 4 * 60000;
    var GONE_MS = 10 * 60000;
    var KEEP_OUT_MS = 14 * 86400000;
    var ACCESS = 'access.json';
    var ROLES = [
        ['read', 'Read'],
        ['write', 'Write'],
        ['admin', 'Admin'],
        ['none', 'No access']
    ];

    var store = window.RecapStore, ui = window.EditorShell, make = ui.make;
    function byId(id) { return document.getElementById(id); }
    var statusEl = byId('control-status'), errorEl = byId('control-error');
    var onlineEl = byId('control-online'), peopleEl = byId('control-people'), logEl = byId('control-log');

    var me = null;              /* the login of this tab while somebody is logged in */
    var role = '';
    var access = {};
    var accessSha = '';
    var place = null;           /* { path, sha } of this tab's own file */
    var lastLook = 0, lastBeat = 0, lastInput = 0;
    var files = {};             /* sha -> content of the files already read */
    var sessions = [], persons = {}, logRows = null, logAt = 0;
    var drawn = {};             /* what each list shows now, so that it is only redrawn after a change */
    var isBusy = false, isLoading = false;

    function now() { return window.EditLock.now(); }

    function wait(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    /* Another change arrived at the same moment, or the file is not the version we know. */
    function isClash(err) {
        return err.status === 409 || err.status === 422 || err.status === 404;
    }

    /* Rights */
    function setRole(next) {
        if (role === next) return;
        role = next;
        var isAdmin = role === 'admin', tab = byId('tab-control');
        byId('user-role').textContent = isAdmin ? 'Admin' : role === 'read' ? 'Can read' : 'Editor';
        tab.hidden = !isAdmin;
        if (!isAdmin && !byId('panel-control').hidden) ui.show('overview');
        else if (isAdmin && location.hash === '#control') ui.show('control');
        document.dispatchEvent(new CustomEvent('byu-role'));
    }

    function endLogin(message) {
        document.dispatchEvent(new CustomEvent('byu-logged-out', { detail: { message: message } }));
    }

    function takeAccess(value, sha) {
        if (accessSha && Number(value.n || 0) < Number(access.n || 0)) return;     /* an older copy */
        access = value;
        accessSha = sha;
        var next = store.roleOf(access, me.check);
        if (access.out && access.out[me.sid]) endLogin('An admin logged you out. What you typed is still here after you log in again.');
        else if (next === 'none') endLogin('Your ID number has no access at the moment. Please ask the site owner.');
        else setRole(next);
    }

    async function look() {
        var self = me;
        lastLook = Date.now();
        var file = await store.team.read(ACCESS);
        if (me && me === self) takeAccess(file.value, file.sha);
    }

    /* This tab's own file */
    function myEntry() {
        return {
            sid: me.sid, id: me.id, name: me.name, check: me.check, beat: now(),
            since: me.since + now() - Date.now(), active: lastInput + now() - Date.now()
        };
    }

    async function register() {
        var self = me;
        var path = 'online/' + me.sid + '-' + Math.random().toString(36).slice(2, 8) + '.json';
        for (var tries = 0; tries < 5 && me === self; tries++) {
            if (tries) await wait(400 * tries);
            try {
                lastBeat = Date.now();
                var sha = await store.team.write(path, myEntry(), '');
                if (me === self) place = { path: path, sha: sha };
                else store.team.remove(path, sha).catch(function () {});
                return;
            } catch (err) {
                if (!isClash(err)) throw err;
            }
        }
    }

    async function beat() {
        var self = me, mine = place;
        lastBeat = Date.now();
        if (!mine) return register();
        for (var tries = 0; tries < 4 && me === self; tries++) {
            if (tries) await wait(400 * tries);
            try {
                mine.sha = await store.team.write(mine.path, myEntry(), mine.sha);
                return;
            } catch (err) {
                if (!isClash(err)) throw err;
            }
        }
        if (me === self) return register();
    }

    async function rememberPerson() {
        var path = 'people/' + me.check.slice(0, 16) + '.json';
        var entry = { check: me.check, id: me.id, name: me.name, at: now() };
        for (var tries = 0; tries < 4; tries++) {
            if (tries) await wait(500 * tries);
            try {
                await store.team.write(path, entry, (await store.team.read(path)).sha);
                return;
            } catch (err) {
                if (!isClash(err)) throw err;
            }
        }
    }

    function leave() {
        if (me && place) store.team.remove(place.path, place.sha, true).catch(function () {});
        place = null;
    }
    window.addEventListener('pagehide', leave);

    ['pointerdown', 'keydown', 'input'].forEach(function (type) {
        document.addEventListener(type, function () { lastInput = Date.now(); }, true);
    });

    function lost(err) {
        if (err.code === 'login') document.dispatchEvent(new CustomEvent('byu-login-lost'));
    }

    function tick() {
        if (!me) return;
        if (!document.hidden || Date.now() - lastLook >= HIDDEN_LOOK_MS) look().catch(lost);
        if (Date.now() - lastBeat >= BEAT_MS) beat().catch(lost);
        if (!document.hidden) loadControl();
    }
    setInterval(tick, LOOK_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });

    document.addEventListener('byu-login', async function (e) {
        me = store.me();
        role = '';
        access = {};
        accessSha = '';
        place = null;
        sessions = [];
        persons = {};
        logRows = null;
        drawn = {};
        files = {};
        lastInput = lastBeat = lastLook = Date.now();
        setRole(store.roleOf({}, me.check));
        var self = me;
        try {
            await window.EditLock.clockReady();
            if (me === self) await look();
            if (me === self) await register();
            if (me === self && !e.detail.continued) await rememberPerson();
        } catch (err) {
            lost(err);
        }
        if (me === self) loadControl();
    });

    /* Editor control: reading */
    async function readFile(sha) {
        if (!files[sha]) files[sha] = await store.team.blob(sha);
        return files[sha];
    }

    async function loadControl() {
        if (!me || role !== 'admin' || byId('panel-control').hidden || isLoading) return;
        isLoading = true;
        var self = me;
        try {
            var list = await store.team.list();
            var found = await Promise.all(list.filter(function (f) {
                return /^(online|people)\/[\w-]+\.json$/.test(f.path);
            }).map(async function (f) {
                return { path: f.path, sha: f.sha, value: await readFile(f.sha) };
            }));
            if (me !== self) return;
            useFiles(found);
            if (!logRows || Date.now() - logAt > 60000) {
                logRows = await window.LoginLog.read();
                logAt = Date.now();
            }
            if (me !== self) return;
            ui.showAlert(errorEl, '');
        } catch (err) {
            if (me !== self) return;
            lost(err);
            if (err.code !== 'login') ui.showAlert(errorEl, 'The list could not be loaded. It is tried again every few seconds.');
        } finally {
            isLoading = false;
        }
        draw();
    }

    function useFiles(found) {
        var newest = {};
        persons = {};
        found.forEach(function (f) {
            if (f.path.indexOf('people/') === 0) {
                persons[f.value.check] = f.value;
            } else if (now() - f.value.beat > GONE_MS) {
                store.team.remove(f.path, f.sha).catch(function () {});     /* computer off, or crashed */
            } else if (!newest[f.value.sid] || newest[f.value.sid].beat < f.value.beat) {
                newest[f.value.sid] = Object.assign({ path: f.path, sha: f.sha }, f.value);
            }
        });
        sessions = Object.keys(newest).map(function (sid) { return newest[sid]; })
            .sort(function (a, b) { return a.since - b.since; });
    }

    /* Editor control: showing */
    var timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

    function berlinDay(time) { return window.EventStore.today(new Date(time)); }

    function when(time) {
        var day = berlinDay(time);
        return (day === berlinDay(now()) ? 'today' : ui.dayAndDate(day)) + ' at ' + timeFmt.format(new Date(time));
    }

    function lasting(ms) {
        var minutes = Math.max(0, Math.floor(ms / 60000)), hours = Math.floor(minutes / 60);
        if (!minutes) return 'less than a minute';
        return (hours ? hours + ' h ' : '') + (minutes % 60 ? minutes % 60 + ' min' : '');
    }

    /* Draws a list only if it changed, so that nothing jumps while somebody uses it. */
    function drawList(el, name, key, build) {
        key = JSON.stringify(key);
        if (drawn[name] === key) return;
        drawn[name] = key;
        var had = el.contains(document.activeElement) && document.activeElement.dataset.focus;
        el.replaceChildren.apply(el, build());
        if (had) {
            var again = Array.from(el.querySelectorAll('[data-focus]')).find(function (x) { return x.dataset.focus === had; });
            if (again) again.focus();
        }
    }

    function personRow(name, tags, lines, control) {
        var row = make('div', 'ed-person');
        var initial = make('span', 'ed-avatar', (Array.from(name)[0] || '?').toUpperCase());
        initial.setAttribute('aria-hidden', 'true');
        var text = make('div', 'ed-person-text');
        var head = make('p', 'ed-person-name');
        head.appendChild(make('strong', '', name));
        tags.forEach(function (tag) { head.appendChild(make('span', 'ed-tag ' + tag[1], tag[0])); });
        text.appendChild(head);
        lines.forEach(function (line) { text.appendChild(make('p', 'ed-person-note', line)); });
        row.append(initial, text);
        if (control) row.appendChild(control);
        return row;
    }

    function drawOnline() {
        var holder = window.EditLock.holder();
        var shown = sessions.filter(function (s) { return !(access.out && access.out[s.sid]); });
        byId('control-count').textContent = String(shown.length);
        drawList(onlineEl, 'online', [shown, holder && holder.sid, Math.floor(now() / 60000), isBusy], function () {
            if (!shown.length) return [make('p', 'ed-empty', 'Loading\u2026')];
            return shown.map(function (s) {
                var isMe = s.sid === me.sid, tags = [], idle = now() - (isMe ? lastInput + now() - Date.now() : s.active);
                if (holder && holder.sid === s.sid) tags.push(['Editing now', 'ed-tag--edited']);
                if (isMe) tags.push(['This is you', 'ed-tag--live']);
                var button = null;
                if (!isMe) {
                    button = ui.button('ed-btn ed-btn--small ed-btn--danger', 'logout', 'Log out');
                    button.setAttribute('aria-label', 'Log out ' + s.name);
                    button.dataset.focus = 'out-' + s.sid;
                    button.disabled = isBusy;
                    button.addEventListener('click', function () { logOut(s); });
                }
                /* The file is touched every four minutes, so a shorter break is not known. */
                return personRow(s.name, tags, [
                    'ID number ' + s.id,
                    'Logged in ' + when(s.since) + ' \u00B7 for ' + lasting(now() - s.since) +
                        (idle > BEAT_MS + 60000 ? ' \u00B7 nothing done for ' + lasting(idle) : ' \u00B7 active')
                ], button);
            });
        });
    }

    function nameOf(check, index) {
        return persons[check] ? persons[check].name : 'Person ' + (index + 1);
    }

    function drawPeople() {
        drawList(peopleEl, 'people', [access.people, persons, isBusy], function () {
            return store.people.map(function (check, index) {
                var known = persons[check], isOwner = index === 0;
                var wrap = make('div', 'ed-control ed-select');
                var select = make('select');
                select.setAttribute('aria-label', 'Right of ' + nameOf(check, index));
                select.dataset.focus = 'role-' + index;
                ROLES.forEach(function (r) {
                    var option = make('option', '', r[1]);
                    option.value = r[0];
                    select.appendChild(option);
                });
                select.value = store.roleOf(access, check);
                select.disabled = isBusy || isOwner || check === me.check;
                select.addEventListener('change', function () { giveRight(check, index, select.value); });
                wrap.appendChild(select);
                return personRow(nameOf(check, index), isOwner ? [['Owner', 'ed-tag--live']] : [], [
                    known ? 'ID number ' + known.id + ' \u00B7 last login ' + when(known.at) : 'Has not logged in since this page exists'
                ], wrap);
            });
        });
    }

    function drawLog() {
        if (!logRows) return;
        drawList(logEl, 'log', logRows.slice(0, 50), function () {
            if (!logRows.length) return [make('p', 'ed-empty', 'No logins yet.')];
            var table = make('table', 'ed-log'), head = make('tr'), body = make('tbody'), top = make('thead');
            ['Date', 'Time', 'Name', 'What happened', 'Time spent'].forEach(function (title) {
                var th = make('th', '', title);
                th.scope = 'col';
                head.appendChild(th);
            });
            top.appendChild(head);
            logRows.slice(0, 50).forEach(function (cells) {
                var tr = make('tr');
                cells.forEach(function (cell, i) {
                    tr.appendChild(make('td', '', i === 0 && /^\d{4}-\d\d-\d\d$/.test(cell) ? ui.dayAndDate(cell) : cell));
                });
                body.appendChild(tr);
            });
            table.append(top, body);
            return [table];
        });
    }

    function draw() {
        if (!me || role !== 'admin') return;
        drawOnline();
        drawPeople();
        drawLog();
    }
    document.addEventListener('byu-panel', loadControl);

    /* Editor control: changing */
    async function changeAccess(edit) {
        for (var tries = 0; tries < 6; tries++) {
            if (tries) await wait(300 * tries);
            await look();
            if (!me || role !== 'admin') throw new Error('Not an admin');
            var next = JSON.parse(JSON.stringify(access));
            next.people = next.people || {};
            next.out = next.out || {};
            Object.keys(next.out).forEach(function (sid) { if (now() - next.out[sid] > KEEP_OUT_MS) delete next.out[sid]; });
            edit(next);
            next.n = (next.n || 0) + 1;
            try {
                accessSha = await store.team.write(ACCESS, next, accessSha);
                access = next;
                return;
            } catch (err) {
                if (!isClash(err)) throw err;
            }
        }
        throw new Error('Busy');
    }

    function change(edit, done, options) {
        if (isBusy) return;
        isBusy = true;
        draw();
        ui.toast(statusEl, 'Saving\u2026', { busy: true });
        changeAccess(edit).then(function () {
            ui.toast(statusEl, done, options);
        }).catch(function (err) {
            ui.toast(statusEl, '');
            lost(err);
            if (me && err.code !== 'login') ui.showAlert(errorEl, 'This could not be saved. Please try again.');
        }).finally(function () {
            isBusy = false;
            drawn.people = '';      /* a choice that was not saved jumps back */
            draw();
        });
    }

    function giveRight(check, index, next) {
        var before = store.roleOf(access, check), name = nameOf(check, index);
        var texts = {
            read: ' can now only read.', write: ' can now read and edit.',
            admin: ' is now an admin and can open this page too.', none: ' has no access any more and is logged out.'
        };
        change(function (a) { a.people[check] = { role: next }; }, name + texts[next], {
            action: { text: 'Undo', run: function () {
                change(function (a) { a.people[check] = { role: before }; }, name + texts[before].replace(' now', ' again'));
            } }
        });
    }

    function logOut(s) {
        change(function (a) { a.out[s.sid] = now(); },
            s.name + ' is being logged out. This takes about 15 seconds, or a minute if their window is in the background.');
        store.team.remove(s.path, s.sha).catch(function () {});
    }

    window.Team = {
        role: function () { return role; },

        /* Asks again. Afterwards role() is up to date, or nobody is logged in any more. */
        check: look,

        /* Logged out. Call this before the key is forgotten. */
        leave: function () {
            leave();
            me = null;
            role = '';
            byId('tab-control').hidden = true;
            [onlineEl, peopleEl, logEl].forEach(function (el) { el.replaceChildren(); });
        }
    };
})();
