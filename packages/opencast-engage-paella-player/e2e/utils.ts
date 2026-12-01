import { expect } from '@playwright/test';
import { test as base } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ID_strong_river from './__mock__/search/episode/ID-strong-river-flowing-down-the-green-forest.json' with { type: 'json' };
import search_list from './__mock__/search/list.json' with { type: 'json' };
import infome from './__mock__/info/me.json' with { type: 'json' };

export const VIDEO_ID = 'ID-strong-river-flowing-down-the-green-forest';

export const playerInstanceStr = '__paella_instances__[0]';

export const getPlayerState = async (page: Page): Promise<Record<string, string>> =>
    await page.evaluate(`${playerInstanceStr}.PlayerState`);

export const waitState = async (page: Page, state: string): Promise<void> => {
    await page.evaluate(`${playerInstanceStr}.waitState(${state})`);
};

export const getState = async (page: Page): Promise<string> =>
    await page.evaluate(`${playerInstanceStr}.state`);

export const clickToStartVideo = async (page: Page): Promise<void> => {
    const PlayerState = await getPlayerState(page);
    await waitState(page, PlayerState.MANIFEST);
    await page.click('#playerContainerClickArea');
    await waitState(page, PlayerState.LOADED);
    await expect(await getState(page)).toBe(PlayerState.LOADED);
};

export const playVideo = async (page: Page): Promise<void> =>
    await page.evaluate(`${playerInstanceStr}.play()`);
export const pauseVideo = async (page: Page): Promise<void> =>
    await page.evaluate(`${playerInstanceStr}.pause()`);

/* ---------------------------------------------------------------------------
 * Offline Opencast mock server.
 *
 * The suite must never talk to a real Opencast instance: every server call is
 * answered by the fixtures under __mock__. Requests are matched by parsing the
 * URL (pathname + query params) instead of by an exact glob string, because
 * Playwright anchors a glob to the whole URL: as soon as the player adds a
 * query parameter (e.g. the "&limit=1" of the episode lookup) an exact glob
 * stops matching and the request silently falls through to the Vite proxy,
 * which points at a real Opencast server.
 *
 * Anything not covered by a rule is reported by the offline guard below, so a
 * mock that stops matching fails the test instead of quietly hitting the
 * network.
 * ------------------------------------------------------------------------- */

const DEV_SERVER_ORIGIN = 'http://127.0.0.1:7070';
const MOCK_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '__mock__');
const MOCK_STATIC_PATH = '/test_mock_static/';

const MIME_TYPES: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.xml': 'application/xml',
    '.json': 'application/json',
    '.vtt': 'text/vtt',
};

const contentTypeOf = (filePath: string): string =>
    MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';

/* Serves a fixture file, honouring the Range requests the video element makes. */
const fulfillFixtureFile = async (route: Route, filePath: string): Promise<void> => {
    if (!fs.existsSync(filePath)) {
        return route.fulfill({ status: 404, body: `missing e2e mock fixture: ${filePath}` });
    }

    const file = fs.readFileSync(filePath);
    const type = contentTypeOf(filePath);
    const range = /^bytes=(\d*)-(\d*)$/.exec(route.request().headers()['range'] ?? '');

    if (range) {
        const start = range[1] === '' ? 0 : parseInt(range[1], 10);
        const end =
            range[2] === '' ? file.length - 1 : Math.min(parseInt(range[2], 10), file.length - 1);
        if (start > end || start >= file.length) {
            return route.fulfill({
                status: 416,
                headers: { 'content-range': `bytes */${file.length}` },
            });
        }
        return route.fulfill({
            status: 206,
            headers: {
                'content-type': type,
                'content-range': `bytes ${start}-${end}/${file.length}`,
                'accept-ranges': 'bytes',
            },
            body: file.subarray(start, end + 1),
        });
    }

    return route.fulfill({
        status: 200,
        headers: { 'content-type': type, 'accept-ranges': 'bytes' },
        body: file,
    });
};

/*
 * Opencast endpoints the Vite dev server proxies to a real server (see
 * `server.proxy` in vite.config.ts). Anything reaching them unmocked must fail
 * the test rather than be answered by the internet.
 */
const PROXIED_OPENCAST_PREFIXES = [
    '/search',
    '/series',
    '/info',
    '/engage',
    '/editor-ui',
    '/editor',
    '/usertracking',
];

type MockRule = {
    name: string;
    match: (url: URL) => boolean;
    handle: (route: Route) => Promise<void>;
};

const MOCK_RULES: MockRule[] = [
    {
        // The player asks for `/search/episode.json?id=<id>&limit=1`.
        name: 'search episode by id',
        match: (url) =>
            url.pathname === '/search/episode.json' && url.searchParams.get('id') === VIDEO_ID,
        handle: (route) => route.fulfill({ json: ID_strong_river }),
    },
    {
        // The search page asks for `/search/episode.json?limit=..&offset=..&sid=..&sort=..`.
        name: 'search results listing',
        match: (url) => url.pathname === '/search/episode.json',
        handle: (route) => route.fulfill({ json: search_list }),
    },
    {
        name: 'logged user',
        match: (url) => url.pathname === '/info/me.json',
        handle: (route) => route.fulfill({ json: infome }),
    },
    {
        name: 'annotations (unsupported)',
        match: (url) => url.pathname.startsWith('/annotation/'),
        handle: (route) => route.fulfill({ status: 404 }),
    },
    {
        // Media, catalogs and previews referenced by the episode fixtures.
        // Paella 7 served these through the webpack dev server static mapping;
        // Vite has no equivalent, so they are served from here.
        name: 'mock static media',
        match: (url) => url.pathname.startsWith(MOCK_STATIC_PATH),
        handle: (route) =>
            fulfillFixtureFile(
                route,
                path.join(
                    MOCK_DIR,
                    'static',
                    new URL(route.request().url()).pathname.split(MOCK_STATIC_PATH)[1],
                ),
            ),
    },
    {
        // Last rule on purpose: the rules above may cover some of these paths.
        name: 'unmocked Opencast endpoint',
        match: (url) => PROXIED_OPENCAST_PREFIXES.some((p) => url.pathname.startsWith(p)),
        handle: (route) => route.abort(),
    },
];

const mockOpencastServer = async (
    page: Page,
): Promise<{ externalRequests: string[]; unmockedRequests: string[] }> => {
    const externalRequests: string[] = [];
    const unmockedRequests: string[] = [];

    await page.route('**/*', async (route) => {
        const requestUrl = route.request().url();
        const url = new URL(requestUrl);

        if (url.origin !== DEV_SERVER_ORIGIN) {
            externalRequests.push(requestUrl);
            return route.abort();
        }

        const rule = MOCK_RULES.find((candidate) => candidate.match(url));
        if (rule) {
            if (rule.name === 'unmocked Opencast endpoint') {
                unmockedRequests.push(requestUrl);
            }
            return rule.handle(route);
        }

        // Not an Opencast call: let the Vite dev server serve the application.
        return route.fallback();
    });

    return { externalRequests, unmockedRequests };
};

export const test = base.extend({
    page: async ({ page }, use) => {
        const { externalRequests, unmockedRequests } = await mockOpencastServer(page);

        await use(page);

        expect(
            externalRequests,
            'e2e tests must run without a real Opencast server, but these requests left the local dev server:',
        ).toEqual([]);
        expect(
            unmockedRequests,
            'these Opencast endpoints are proxied to a real server and have no fixture in e2e/__mock__ (add a mock rule for them):',
        ).toEqual([]);
    },
});
