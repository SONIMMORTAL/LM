import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MORE_NAV,
    ROOM_HREF,
    SITE_NAV,
    currentSection,
    navMatch,
    normalizePath,
    pageName,
    showsSiteFooter,
    showsSiteHeader,
} from '../src/components/layout/navItems.ts';

const item = (href: string) => {
    const found = [...SITE_NAV, ...MORE_NAV].find((entry) => entry.href === href);
    assert.ok(found, `no nav item for ${href}`);
    return found;
};

describe('site nav', () => {
    test('lists the sections the owner asked for, in order', () => {
        assert.deepEqual(
            SITE_NAV.map((entry) => entry.label),
            ['Music', 'Shop', 'Videos', 'Films', 'Black Book', 'Magazine']
        );
        assert.equal(item('/?view=mag').label, 'Magazine');
        assert.equal(currentSection('/bio')?.label, 'Magazine');
        assert.equal(item('/gallery').label, 'Black Book');
    });

    test('the room is the home', () => {
        assert.equal(ROOM_HREF, '/');
        assert.equal(pageName('/'), 'The room');
    });

    test('a page lights up its own pill as the page, and its section for pages under it', () => {
        assert.equal(navMatch('/music', item('/music')), 'page');
        assert.equal(navMatch('/music/lost-city', item('/music')), 'section');
        assert.equal(navMatch('/shop/product/123', item('/shop')), 'section');
        assert.equal(navMatch('/musical', item('/music')), false);
        assert.equal(navMatch('/videos', item('/music')), false);
    });

    test('the crew pages belong to the magazine', () => {
        assert.equal(currentSection('/artists/shadow-the-great')?.label, 'Magazine');
        assert.equal(pageName('/artists/oso-dope'), 'Magazine');
    });

    test('names every inner page for the phone bar', () => {
        const expected: Record<string, string> = {
            '/music': 'Music',
            '/music/god-is-good': 'Music',
            '/shop': 'Shop',
            '/shop/product/42': 'Shop',
            '/videos': 'Videos',
            '/loaf-films': 'Films',
            '/gallery': 'Black Book',
            '/bio': 'Magazine',
            '/audiobook': 'Audio Book',
            '/download': 'Download',
            '/vip': 'VIP',
            '/vip/verify': 'VIP',
            '/stoop': 'The Stoop',
            '/forum': 'Forum',
            '/contact': 'Films',
            '/no-such-page': 'Loaf Records',
        };
        for (const [path, name] of Object.entries(expected)) assert.equal(pageName(path), name, path);
    });

    test('ignores query strings, hashes and a trailing slash', () => {
        assert.equal(normalizePath('/shop/?sort=new#top'), '/shop');
        assert.equal(normalizePath(''), '/');
        assert.equal(normalizePath(null), '/');
        assert.equal(navMatch('/music/?x=1', item('/music')), 'page');
    });

    test('the shared header stays out of the room and the admin; the footer only out of the admin', () => {
        assert.equal(showsSiteHeader('/'), false);
        assert.equal(showsSiteHeader('/?view=crate'), false);
        assert.equal(showsSiteHeader('/admin'), false);
        assert.equal(showsSiteHeader('/admin/orders'), false);
        for (const path of ['/music', '/shop/product/1', '/bio', '/audiobook', '/download', '/administrator']) {
            assert.equal(showsSiteHeader(path), true, path);
        }
        assert.equal(showsSiteFooter('/'), false);
        assert.equal(showsSiteFooter('/admin/orders'), false);
        assert.equal(showsSiteFooter('/music'), true);
    });

    test('"/index" (how Vercel re-renders "/" on revalidate) is the room, not an inner page', () => {
        assert.equal(normalizePath('/index'), '/');
        assert.equal(normalizePath('/index/'), '/');
        assert.equal(showsSiteHeader('/index'), false);
        assert.equal(showsSiteFooter('/index'), false);
        assert.equal(pageName('/index'), 'The room');
        assert.equal(showsSiteHeader('/indexes'), true);
    });
});
