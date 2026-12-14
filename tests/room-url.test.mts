import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalFallback } from '../src/lib/room/fallback.ts';
import {
    VIEW_PARAMS,
    isSameThing,
    isYouTubeId,
    parentRoute,
    parseRoomDefault,
    parseRoomFlags,
    parseRoomUrl,
    roomWanted,
    sameRoute,
    serializeRoomUrl,
    stationForView,
    isRoomView,
    type RoomRoute,
    historyMode,
} from '../src/lib/room/url.ts';

describe('parseRoomUrl / serializeRoomUrl', () => {
    test('round-trips every kind of route', () => {
        const routes: RoomRoute[] = [
            { view: null },
            { view: 'crate' },
            { view: 'crate', item: 'lost-city' },
            { view: 'rack', product: '401419855', color: 'Black' },
            { view: 'tv', v: 'OOx9QAeRo8E' },
            { view: 'book', page: 4 },
            { view: 'mag', who: 'oso-dope' },
            { view: 'mag', page: 5 },
            { view: 'accessories', product: '391357364' },
            { view: 'dvd', v: '6-9cYB0_E14' },
            { view: 'table' },
        ];
        for (const route of routes) {
            assert.ok(sameRoute(parseRoomUrl(serializeRoomUrl(route)), route), JSON.stringify(route));
        }
    });

    test('keeps the parameters that are not the route', () => {
        assert.equal(serializeRoomUrl({ view: 'crate', item: 'lost-city' }, '?room=1&quality=low'), '?room=1&quality=low&view=crate&item=lost-city');
        assert.equal(serializeRoomUrl({ view: null }, '?room=1&view=crate&item=lost-city'), '?room=1');
        assert.equal(serializeRoomUrl({ view: null }, ''), '');
    });

    test('drops anything malformed rather than trusting it', () => {
        assert.deepEqual(parseRoomUrl('?view=basement'), { view: null });
        assert.deepEqual(parseRoomUrl('?view=crate&item=../../etc&page=-1&v=<script>'), { view: 'crate' });
        assert.deepEqual(parseRoomUrl('?view=rack&product=12ab'), { view: 'rack' });
        assert.deepEqual(parseRoomUrl(''), { view: null });
    });
});

describe('parentRoute', () => {
    test('item → zone → overview → nowhere', () => {
        assert.deepEqual(parentRoute({ view: 'crate', item: 'lost-city' }), { view: 'crate' });
        assert.deepEqual(parentRoute({ view: 'crate' }), { view: null });
        assert.equal(parentRoute({ view: null }), null);
    });

    test('a product, a video and the open book or magazine step back to their zone', () => {
        assert.deepEqual(parentRoute({ view: 'rack', product: '401419855', color: 'Black' }), { view: 'rack' });
        assert.deepEqual(parentRoute({ view: 'accessories', product: '391357364' }), { view: 'accessories' });
        assert.deepEqual(parentRoute({ view: 'tv', v: 'OOx9QAeRo8E' }), { view: 'tv' });
        assert.deepEqual(parentRoute({ view: 'dvd', v: 'OOx9QAeRo8E' }), { view: 'dvd' });
        assert.deepEqual(parentRoute({ view: 'book', page: 3 }), { view: 'table' });
        assert.deepEqual(parentRoute({ view: 'book' }), { view: 'table' });
        assert.deepEqual(parentRoute({ view: 'mag', who: 'oso-dope' }), { view: 'table' });
        assert.deepEqual(parentRoute({ view: 'table' }), { view: null });
        assert.deepEqual(parentRoute({ view: 'tv' }), { view: null });
    });
});

describe('isSameThing', () => {
    test('page turns and colour changes stay on the same thing; a new product or video does not', () => {
        assert.ok(isSameThing({ view: 'book' }, { view: 'book', page: 2 }));
        assert.ok(isSameThing({ view: 'book', page: 2 }, { view: 'book', page: 3 }));
        assert.ok(isSameThing({ view: 'mag', who: 'shadow-the-great' }, { view: 'mag', who: 'oso-dope' }));
        assert.ok(isSameThing({ view: 'rack', product: '1', color: 'Black' }, { view: 'rack', product: '1', color: 'White' }));
        assert.ok(!isSameThing({ view: 'rack', product: '1' }, { view: 'rack', product: '2' }));
        assert.ok(!isSameThing({ view: 'rack' }, { view: 'rack', product: '2' }));
        assert.ok(!isSameThing({ view: 'tv', v: 'OOx9QAeRo8E' }, { view: 'tv', v: '41Zx0etfnkM' }));
        assert.ok(!isSameThing({ view: 'table' }, { view: 'book' }));
    });
});

describe('view parameters', () => {
    test('each view keeps only its own parameters', () => {
        assert.deepEqual(parseRoomUrl('?view=tv&v=OOx9QAeRo8E&item=lost-city&product=12'), { view: 'tv', v: 'OOx9QAeRo8E' });
        assert.deepEqual(parseRoomUrl('?view=dvd&v=OOx9QAeRo8E'), { view: 'dvd', v: 'OOx9QAeRo8E' });
        assert.deepEqual(parseRoomUrl('?view=accessories&product=391357364&page=2'), { view: 'accessories', product: '391357364' });
        assert.deepEqual(parseRoomUrl('?view=mag&who=oso-dope&page=3'), { view: 'mag', who: 'oso-dope', page: 3 });
        assert.deepEqual(parseRoomUrl('?view=book&page=7&who=x'), { view: 'book', page: 7 });
        assert.deepEqual(parseRoomUrl('?view=table&page=2'), { view: 'table' });
        // A colour means nothing without its product
        assert.deepEqual(parseRoomUrl('?view=rack&color=Black'), { view: 'rack' });
        assert.deepEqual(parseRoomUrl('?view=rack&product=401419855&color=Navy%20Blazer'), { view: 'rack', product: '401419855', color: 'Navy Blazer' });
        assert.deepEqual(parseRoomUrl('?view=rack&product=401419855&color=%3Cb%3E'), { view: 'rack', product: '401419855' });
        for (const [view, params] of Object.entries(VIEW_PARAMS)) assert.ok(Array.isArray(params), view);
    });

    test('YouTube ids', () => {
        assert.ok(isYouTubeId('OOx9QAeRo8E'));
        assert.ok(isYouTubeId('6-9cYB0_E14'));
        assert.ok(!isYouTubeId('<script>'));
        assert.ok(!isYouTubeId(''));
        assert.ok(!isYouTubeId(null));
    });
});

describe('stationForView', () => {
    test('the black book and magazine are seen from the table', () => {
        assert.equal(stationForView('book'), 'table');
        assert.equal(stationForView('mag'), 'table');
        assert.equal(stationForView('crate'), 'crate');
        assert.equal(stationForView(null), 'overview');
    });
});

describe('canonicalFallback', () => {
    test('sends deep links to the page that holds the same thing', () => {
        assert.equal(canonicalFallback({ view: 'crate', item: 'lost-city' }), '/music/lost-city');
        assert.equal(canonicalFallback({ view: 'crate', item: 'darkside' }), '/videos?v=6-9cYB0_E14');
        assert.equal(canonicalFallback({ view: 'crate', item: 'god-is-good-audiobook' }), '/audiobook');
        assert.equal(canonicalFallback({ view: 'crate', item: 'not-a-release' }), '/music');
        assert.equal(canonicalFallback({ view: 'rack', product: '401419855' }), '/shop/product/401419855');
        assert.equal(canonicalFallback({ view: 'tv', v: 'OOx9QAeRo8E' }), '/videos?v=OOx9QAeRo8E');
        assert.equal(canonicalFallback({ view: 'book', page: 2 }), '/gallery');
        assert.equal(canonicalFallback({ view: 'mag', who: 'oso-dope' }), '/artists/oso-dope');
        assert.equal(canonicalFallback({ view: 'mag', who: 'shadow' }), '/artists/shadow-the-great');
        assert.equal(canonicalFallback({ view: 'mag', who: 'crew' }), '/bio');
        assert.equal(canonicalFallback({ view: 'mag', who: 'faq' }), '/bio');
        assert.equal(canonicalFallback({ view: null }), null);
        assert.equal(canonicalFallback({ view: 'accessories', product: '391357364' }), '/shop/product/391357364');
        assert.equal(canonicalFallback({ view: 'rack' }), '/shop');
        assert.equal(canonicalFallback({ view: 'dvd', v: '41Zx0etfnkM' }), '/videos?v=41Zx0etfnkM');
        assert.equal(canonicalFallback({ view: 'dvd' }), '/videos');
        assert.equal(canonicalFallback({ view: 'table' }), '/gallery');
        assert.equal(canonicalFallback({ view: 'mag' }), '/bio');
    });
});

describe('room switches', () => {
    test('?room= and ?quality= are read; nonsense is ignored', () => {
        assert.deepEqual(parseRoomFlags('?room=1&quality=low&debug=room'), { room: 'on', quality: 'low', debug: 'room', bake: 'on' });
        assert.deepEqual(parseRoomFlags('?room=0'), { room: 'off', quality: null, debug: null, bake: 'on' });
        assert.deepEqual(parseRoomFlags('?room=yes&quality=ultra'), { room: null, quality: null, debug: null, bake: 'on' });
    });

    test('?bake=0 turns the baked lighting off, anything else leaves it on, and deep links keep it', () => {
        assert.equal(parseRoomFlags('?bake=0').bake, 'off');
        assert.equal(parseRoomFlags('').bake, 'on');
        assert.equal(parseRoomFlags('?bake=1').bake, 'on');
        assert.equal(parseRoomFlags('?bake=off').bake, 'on');
        assert.equal(serializeRoomUrl({ view: 'book', page: 2 }, '?bake=0'), '?bake=0&view=book&page=2');
        assert.equal(serializeRoomUrl({ view: null }, '?view=book&bake=0'), '?bake=0');
    });

    test('the room is on for everyone unless held back', () => {
        const base = { flag: parseRoomDefault(undefined), param: null, saved: null, isPhone: false } as const;
        assert.equal(base.flag, 'all');
        assert.deepEqual(roomWanted(base), { on: true, persist: null });
        assert.deepEqual(roomWanted({ ...base, isPhone: true }), { on: true, persist: null }, 'phones get the room too');
        assert.deepEqual(roomWanted({ ...base, param: 'on' }), { on: true, persist: 'set' });
        assert.deepEqual(roomWanted({ ...base, param: 'off' }), { on: false, persist: 'clear' }, '?room=0 stays the opt-out');
        assert.deepEqual(roomWanted({ ...base, saved: '1', param: 'off' }), { on: false, persist: 'clear' });
        assert.deepEqual(roomWanted({ ...base, flag: 'desktop' }), { on: true, persist: null });
        assert.deepEqual(roomWanted({ ...base, flag: 'desktop', isPhone: true }), { on: false, persist: null });
        assert.deepEqual(roomWanted({ ...base, flag: 'off' }), { on: false, persist: null });
        assert.deepEqual(roomWanted({ ...base, flag: 'off', saved: '1' }), { on: true, persist: null });
        assert.deepEqual(roomWanted({ ...base, flag: 'off', param: 'on' }), { on: true, persist: 'set' });
    });

    test('NEXT_PUBLIC_ROOM_DEFAULT holds the room back only by name', () => {
        assert.equal(parseRoomDefault(undefined), 'all');
        assert.equal(parseRoomDefault(''), 'all');
        assert.equal(parseRoomDefault('all'), 'all');
        assert.equal(parseRoomDefault('everyone'), 'all');
        assert.equal(parseRoomDefault('off'), 'off');
        assert.equal(parseRoomDefault(' OFF '), 'off');
        assert.equal(parseRoomDefault('desktop'), 'desktop');
    });
});

describe('the new releases on the counter (?view=shelf)', () => {
    test('an item lifted off the display round-trips, and steps back to the display, then the room', () => {
        const route: RoomRoute = { view: 'shelf', item: 'loudest-loaf' };
        assert.ok(sameRoute(parseRoomUrl(serializeRoomUrl(route)), route));
        assert.equal(serializeRoomUrl(route), '?view=shelf&item=loudest-loaf');
        assert.deepEqual(parentRoute(route), { view: 'shelf' });
        assert.deepEqual(parentRoute({ view: 'shelf' }), { view: null });
        assert.equal(stationForView('shelf'), 'shelf');
        assert.deepEqual(VIEW_PARAMS.shelf, ['item']);
    });

    test("the counter's old links land on the display", () => {
        assert.equal(isRoomView('counter'), false);
        assert.deepEqual(parseRoomUrl('?view=counter'), { view: 'shelf' });
        assert.deepEqual(parseRoomUrl('?view=counter&item=god-is-good'), { view: 'shelf', item: 'god-is-good' });
        assert.ok(!('counter' in VIEW_PARAMS));
        // Nothing else is renamed: unknown views are still the overview
        assert.deepEqual(parseRoomUrl('?view=toString'), { view: null });
        assert.deepEqual(parseRoomUrl('?view=constructor'), { view: null });
    });

    test('without the room, a display link goes to the release\'s own page', () => {
        assert.equal(canonicalFallback({ view: 'shelf', item: 'loudest-loaf' }), '/music/loudest-loaf');
        assert.equal(canonicalFallback({ view: 'shelf', item: 'god-is-good' }), '/music/god-is-good');
        assert.equal(canonicalFallback({ view: 'shelf', item: 'munchies' }), '/videos?v=rYld-JB5zLY');
        assert.equal(canonicalFallback({ view: 'shelf' }), '/music');
    });
});

describe('how the address bar follows a move (historyMode)', () => {
    const overview: RoomRoute = { view: null };
    const shelf: RoomRoute = { view: 'shelf' };
    const item: RoomRoute = { view: 'shelf', item: 'loudest-loaf' };

    test("the opening move off the shutter replaces: a phone's landing becomes /?view=shelf with no entry of its own", () => {
        assert.equal(historyMode({ previous: overview, route: shelf, fromEntrance: true, behind: null }), 'replace');
        // …whatever is behind it
        assert.equal(historyMode({ previous: overview, route: shelf, fromEntrance: true, behind: overview }), 'replace');
        assert.equal(serializeRoomUrl(shelf, '?room=1'), '?room=1&view=shelf');
    });

    test('a move deeper or across pushes, as before', () => {
        assert.equal(historyMode({ previous: overview, route: shelf, fromEntrance: false, behind: null }), 'push');
        assert.equal(historyMode({ previous: shelf, route: item, fromEntrance: false, behind: null }), 'push');
        assert.equal(historyMode({ previous: shelf, route: { view: 'rack' }, fromEntrance: false, behind: overview }), 'push');
    });

    test('stepping up goes back to the entry just behind, or replaces when nothing of ours is there', () => {
        assert.equal(historyMode({ previous: item, route: shelf, fromEntrance: false, behind: shelf }), 'back');
        assert.equal(historyMode({ previous: item, route: shelf, fromEntrance: false, behind: null }), 'replace', 'a deep link straight to the item');
        assert.equal(historyMode({ previous: shelf, route: overview, fromEntrance: false, behind: overview }), 'back');
        // A phone that opened at New releases has nothing behind it: Room replaces, so the browser's Back still leaves the site
        assert.equal(historyMode({ previous: shelf, route: overview, fromEntrance: false, behind: null }), 'replace');
    });

    test('a move within the same thing replaces (a page turned, another colour)', () => {
        assert.equal(historyMode({ previous: { view: 'book', page: 2 }, route: { view: 'book', page: 3 }, fromEntrance: false, behind: { view: 'table' } }), 'replace');
        assert.equal(
            historyMode({ previous: { view: 'rack', product: '7', color: 'Black' }, route: { view: 'rack', product: '7', color: 'White' }, fromEntrance: false, behind: { view: 'rack' } }),
            'replace',
        );
    });
});
