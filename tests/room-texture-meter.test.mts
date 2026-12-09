import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { attachTextureMeter, levelBytes } from '../src/components/room/gpu-texture-meter.ts';

const TEXTURE_2D = 0x0de1;

/** Just enough of a WebGL2 context for the meter's wrappers */
function fakeGl() {
    const noop: (...args: unknown[]) => void = () => {};
    return {
        canvas: { addEventListener: noop, removeEventListener: noop },
        activeTexture: noop,
        bindTexture: noop,
        deleteTexture: noop,
        texStorage2D: noop,
        texStorage3D: noop,
        texImage2D: noop,
        texImage3D: noop,
        compressedTexImage2D: noop,
        generateMipmap: noop,
    };
}

function storage(format: number, width: number, height: number, levels = 1) {
    const gl = fakeGl();
    const meter = attachTextureMeter(gl as unknown as WebGL2RenderingContext);
    const texture = {} as WebGLTexture;
    gl.bindTexture(TEXTURE_2D, texture);
    gl.texStorage2D(TEXTURE_2D, levels, format, width, height);
    const bytes = meter.bytes;
    meter.detach();
    return bytes;
}

describe('GPU texture meter: block-compressed formats', () => {
    test('one level, per format', () => {
        assert.equal(storage(0x93b0, 1024, 1024), 1_048_576, 'ASTC 4x4');
        assert.equal(storage(0x93d0, 1024, 1024), 1_048_576, 'ASTC 4x4 sRGB');
        assert.equal(storage(0x8e8c, 1024, 1024), 1_048_576, 'BC7');
        assert.equal(storage(0x9274, 1024, 1024), 524_288, 'ETC2 RGB');
        assert.equal(storage(0x8d64, 1024, 1024), 524_288, 'ETC1');
        assert.equal(storage(0x83f3, 1024, 1024), 1_048_576, 'DXT5');
        assert.equal(storage(0x83f0, 1024, 1024), 524_288, 'DXT1');
        assert.equal(storage(0x9278, 512, 1024), 524_288, 'ETC2 RGBA');
    });

    test('a full mip chain is block-rounded down to its 1x1 level', () => {
        assert.equal(levelBytes(0x8e8c, 1, 1), 16);
        assert.equal(levelBytes(0x8e8c, 2, 2), 16);
        assert.equal(levelBytes(0x9274, 1, 1), 8);
        let expected = 0;
        for (let l = 0; l < 13; l++) expected += Math.ceil(Math.max(1, 4096 >> l) / 4) ** 2 * 16;
        assert.equal(storage(0x8e8c, 4096, 4096, 13), expected);
        assert.equal(expected - storage(0x8e8c, 4096, 4096, 12), 16, 'the 1x1 level is one 16-byte block');
    });

    test('PVRTC and EAC are counted at their own rates', () => {
        assert.equal(levelBytes(0x8c02, 1024, 1024), 524_288, 'PVRTC RGBA 4bpp');
        assert.equal(levelBytes(0x8c03, 1024, 1024), 262_144, 'PVRTC RGBA 2bpp');
        assert.equal(levelBytes(0x8c00, 1, 1), 32, 'PVRTC 4bpp never under 8x8');
        assert.equal(levelBytes(0x8c01, 1, 1), 32, 'PVRTC 2bpp never under 16x8');
        assert.equal(levelBytes(0x9270, 1024, 1024), 524_288, 'EAC R11');
        assert.equal(levelBytes(0x9272, 1024, 1024), 1_048_576, 'EAC RG11');
    });

    test('uncompressed formats are unchanged', () => {
        assert.equal(storage(0x8058, 1024, 1024), 4_194_304, 'RGBA8');
        assert.equal(storage(0x8c43, 256, 256, 9), [...Array(9).keys()].reduce((s, l) => s + Math.max(1, 256 >> l) ** 2 * 4, 0), 'SRGB8_ALPHA8 with mips');
        assert.equal(storage(0x881a, 64, 64), 64 * 64 * 8, 'RGBA16F');
    });
});
