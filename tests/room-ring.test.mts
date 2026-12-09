import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ANCHORS, COUNTER, CRT, RACK_RAIL, RING_ORDER, ringNeighbour } from '../src/lib/room/stations.ts';

describe('the station ring (dock order and swipes)', () => {
    it('walks the walls clockwise from the counter, with the table as the hub', () => {
        assert.deepEqual(RING_ORDER, ['shelf', 'rack', 'accessories', 'stereo', 'tv', 'crate', 'table']);
    });

    it('really is clockwise seen from above: left wall, back wall left to right, right wall', () => {
        // The counter's display and the rail are on the left (−x), the stereo at the back centre,
        // the TV at the back right and the crate on the right (+x)
        assert.ok(COUNTER.xEnd < 0 && RACK_RAIL.x < 0);
        assert.ok(ANCHORS.stereoCabinet[2] < -3 && Math.abs(ANCHORS.stereoCabinet[0]) < 0.01);
        assert.ok(CRT.base[0] > 2 && CRT.base[2] < -2.5);
        assert.ok(ANCHORS.crate[0] > 3);
    });

    it('steps forward and back, wrapping through the hub', () => {
        assert.equal(ringNeighbour('shelf', 1), 'rack');
        assert.equal(ringNeighbour('rack', -1), 'shelf');
        assert.equal(ringNeighbour('crate', 1), 'table');
        assert.equal(ringNeighbour('table', 1), 'shelf');
        assert.equal(ringNeighbour('shelf', -1), 'table');
        assert.equal(ringNeighbour('stereo', 7), 'stereo');
        assert.equal(ringNeighbour('stereo', -8), 'accessories');
    });

    it('treats the DVD tower as the TV corner', () => {
        assert.equal(ringNeighbour('dvd', 1), 'crate');
        assert.equal(ringNeighbour('dvd', -1), 'stereo');
    });

    it('starts the walk from the overview and the shutter', () => {
        assert.equal(ringNeighbour('overview', 1), 'shelf');
        assert.equal(ringNeighbour('overview', -1), 'table');
        assert.equal(ringNeighbour('entrance', 1), 'shelf');
    });
});
