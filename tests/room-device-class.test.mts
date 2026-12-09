import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { autoStartTier, deviceDprCap, deviceKind, lowEndAndroidGpu } from "../src/lib/room/device-class.ts";
const SAF = (os = "18_5", v = "18.5") => `Mozilla/5.0 (iPhone; CPU iPhone OS ${os} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v} Mobile/15E148 Safari/604.1`;
const CRIOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPADOS = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const AND = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDTAB = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const iphone = (w: number, h: number, dpr = 3, ua = SAF()) => autoStartTier({ userAgent: ua, maxTouchPoints: 5, screenW: w, screenH: h, devicePixelRatio: dpr, renderer: "Apple GPU" }).tier;
const android = (renderer: string, mem: number | null = 8, cores = 8, ua = AND) => autoStartTier({ userAgent: ua, maxTouchPoints: 5, screenW: 412, screenH: 915, devicePixelRatio: 3.5, renderer, deviceMemory: mem, cores }).tier;

test("iPhones: A16+ screens High, the rest Mid", () => {
    assert.equal(iphone(440, 956), "high"); // 16 Pro Max / 17 Pro Max
    assert.equal(iphone(956, 440), "high"); // rotated
    assert.equal(iphone(440, 956, 3, CRIOS), "high"); // Chrome on iOS
    assert.equal(iphone(440, 956, 3, SAF("18_6", "26.0")), "high"); // iOS 26 freezes the OS in the UA
    assert.equal(iphone(402, 874), "high"); // 16 Pro / 17 / 17 Pro
    assert.equal(iphone(393, 852), "high"); // 14 Pro / 15 / 15 Pro / 16
    assert.equal(iphone(430, 932), "high"); // 14 Pro Max / 15 Plus / 15 Pro Max / 16 Plus
    assert.equal(iphone(420, 912), "high"); // Air
    assert.equal(iphone(390, 844), "mid"); // 12 / 13 / 14 / 16e
    assert.equal(iphone(428, 926), "mid"); // 12-13 Pro Max / 14 Plus
    assert.equal(iphone(375, 812), "mid"); // X/XS/11 Pro/12-13 mini
    assert.equal(iphone(414, 896, 2), "mid"); // 11 / XR
    assert.equal(iphone(414, 896, 3), "mid"); // 11 Pro Max / XS Max
    assert.equal(iphone(375, 667, 2), "mid"); // SE 2/3
    assert.equal(iphone(320, 568, 2), "mid");
    assert.equal(iphone(440, 956, 3, IPADOS), "high"); // iPhone on "Request Desktop Website"
});
test("Androids: flagship GPUs with 8 GB High, others Mid", () => {
    assert.equal(android("Adreno (TM) 750"), "high"); // S24 / 8 Gen 3
    assert.equal(android("ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)"), "high"); // S23
    assert.equal(android("Adreno (TM) 830"), "high"); // S25 / 8 Elite
    assert.equal(android("Adreno (TM) 730"), "high"); // 8 Gen 1
    assert.equal(android("Mali-G715"), "high"); // Pixel 8 / 9 (Tensor G3/G4)
    assert.equal(android("Mali-G710"), "high"); // Pixel 7
    assert.equal(android("Immortalis-G720"), "high"); // Dimensity 9300
    assert.equal(android("Xclipse 940"), "high"); // S24 Exynos
    assert.equal(android("PowerVR D-Series DXT-48-1536"), "high"); // Pixel 10
    assert.equal(android("Adreno (TM) 750", 4), "mid"); // low-memory variant
    assert.equal(android("Adreno (TM) 750", null), "high"); // Firefox: no deviceMemory
    assert.equal(android("Adreno (TM) 660"), "mid"); // S21 (2021)
    assert.equal(android("Adreno (TM) 720"), "mid"); // 7 Gen 3 mid-range
    assert.equal(android("Adreno (TM) 710"), "mid");
    assert.equal(android("Adreno (TM) 619"), "mid");
    assert.equal(android("Adreno (TM) 506", 4), "mid"); // never Low
    assert.equal(android("Mali-G78"), "mid"); // Pixel 6 / Exynos 2100
    assert.equal(android("Mali-G68"), "mid");
    assert.equal(android("Mali-G610"), "mid"); // Dimensity 8100
    assert.equal(android("Mali-G72", 4), "mid");
    assert.equal(android("Xclipse 540"), "mid"); // A55
    assert.equal(android("PowerVR Rogue GE8320", 2), "mid");
    assert.equal(android("Adreno (TM) 750", 8, 8, ANDTAB), "high"); // Tab S9-class
});
test("Desktops: High; iPads by screen", () => {
    assert.equal(autoStartTier({ userAgent: MAC, maxTouchPoints: 0, screenW: 1512, screenH: 982, devicePixelRatio: 2, renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)" }).tier, "high");
    assert.equal(autoStartTier({ userAgent: WIN, maxTouchPoints: 0, screenW: 1366, screenH: 768, devicePixelRatio: 1, renderer: "ANGLE (Intel, Intel(R) HD Graphics 520 Direct3D11 vs_5_0 ps_5_0)" }).tier, "high");
    assert.equal(deviceKind({ userAgent: IPADOS, maxTouchPoints: 5 }), "tablet");
    assert.equal(autoStartTier({ userAgent: IPADOS, maxTouchPoints: 5, screenW: 1032, screenH: 1376, devicePixelRatio: 2, renderer: "Apple GPU" }).tier, "high");
    assert.equal(autoStartTier({ userAgent: IPADOS, maxTouchPoints: 5, screenW: 834, screenH: 1194, devicePixelRatio: 2, renderer: "Apple GPU" }).tier, "high");
    assert.equal(autoStartTier({ userAgent: IPADOS, maxTouchPoints: 5, screenW: 820, screenH: 1180, devicePixelRatio: 2, renderer: "Apple GPU" }).tier, "mid");
    assert.equal(autoStartTier({ userAgent: IPADOS, maxTouchPoints: 5, screenW: 744, screenH: 1133, devicePixelRatio: 2, renderer: "Apple GPU" }).tier, "mid");
    assert.equal(autoStartTier({ userAgent: IPADOS, maxTouchPoints: 5, screenW: 810, screenH: 1080, devicePixelRatio: 2, renderer: "Apple GPU" }).tier, "mid");
});

describe("the owner's named phones (2026-12-09)", () => {
    test("iPhone 16 Pro Max and iPhone 16 (Safari and Chrome on iOS) start High; an iPhone 13 starts Mid", () => {
        assert.equal(iphone(440, 956), "high");
        assert.equal(iphone(393, 852), "high");
        assert.equal(iphone(393, 852, 3, CRIOS), "high");
        assert.equal(iphone(390, 844), "mid");
    });
    test("a Galaxy S24 / S25 starts High; older Androids start Mid, never Low", () => {
        assert.equal(android("ANGLE (Qualcomm, Adreno (TM) 750, OpenGL ES 3.2)"), "high");
        assert.equal(android("Adreno (TM) 830"), "high");
        for (const renderer of ["Adreno (TM) 512", "Mali-G52 MC2", "PowerVR Rogue GE8320", "Mali-G72", "Adreno (TM) 610", "Adreno (TM) 308"]) {
            assert.equal(android(renderer, 2, 8), "mid", renderer);
        }
    });
    test("headless or unknown desktops start High", () => {
        assert.equal(autoStartTier({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36", maxTouchPoints: 0, screenW: 1440, screenH: 900, devicePixelRatio: 2, renderer: null }).tier, "high");
    });
});

describe("Android asking for the desktop site (review 2026-12-09)", () => {
    const X11 = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    test("a desktop Linux UA with a touch screen and a phone GPU is an Android: the GPU rule applies", () => {
        const tab = autoStartTier({ userAgent: X11, maxTouchPoints: 5, screenW: 800, screenH: 1340, devicePixelRatio: 1.5, renderer: "Mali-G52 MC2", deviceMemory: 4, cores: 8 });
        assert.deepEqual([tab.tier, tab.kind], ["mid", "tablet"]);
        const phone = autoStartTier({ userAgent: X11, maxTouchPoints: 5, screenW: 384, screenH: 832, devicePixelRatio: 2.8125, renderer: "Adreno (TM) 610", deviceMemory: 4, cores: 8 });
        assert.deepEqual([phone.tier, phone.kind], ["mid", "phone"]);
        // a flagship in desktop mode still starts High
        assert.equal(autoStartTier({ userAgent: X11, maxTouchPoints: 5, screenW: 412, screenH: 915, devicePixelRatio: 3.5, renderer: "Adreno (TM) 750", deviceMemory: 8, cores: 8 }).tier, "high");
    });
    test("Linux PCs, ChromeOS and Windows on Snapdragon stay desktops", () => {
        assert.equal(deviceKind({ userAgent: X11, maxTouchPoints: 0, renderer: "Mesa Intel(R) UHD Graphics 620" }), "desktop");
        assert.equal(deviceKind({ userAgent: X11, maxTouchPoints: 10, renderer: "ANGLE (Intel, Mesa Intel(R) Xe Graphics)" }), "desktop");
        assert.equal(deviceKind({ userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", maxTouchPoints: 10, renderer: "Mali-G72" }), "desktop");
        assert.equal(deviceKind({ userAgent: WIN, maxTouchPoints: 10, renderer: "ANGLE (Qualcomm, Qualcomm(R) Adreno(TM) X1-85 GPU)" }), "desktop");
    });
});

describe("older Androids keep the canvas at DPR 1.5 or under (review 2026-12-09)", () => {
    const sig = (renderer: string, deviceMemory: number | null = 4, ua = AND) => ({ userAgent: ua, maxTouchPoints: 5, screenW: 412, screenH: 915, devicePixelRatio: 2.625, renderer, deviceMemory, cores: 8 });
    test("budget GPUs and 2 GB phones are capped; current mid-range and flagships, iPhones and desktops are not", () => {
        for (const r of ["Adreno (TM) 308", "Adreno (TM) 506", "Adreno (TM) 512", "Adreno (TM) 610", "Mali-G52 MC2", "Mali-G57 MC2", "Mali-G72 MP3", "Mali-T830", "PowerVR Rogue GE8320"]) {
            assert.equal(lowEndAndroidGpu(r), true, r);
            assert.equal(deviceDprCap(sig(r)), 1.5, r);
        }
        for (const r of ["Adreno (TM) 619", "Adreno (TM) 642L", "Adreno (TM) 750", "Mali-G68 MC4", "Mali-G76 MP12", "Mali-G715-Immortalis MC11", "Xclipse 940"]) {
            assert.equal(lowEndAndroidGpu(r), false, r);
            assert.equal(deviceDprCap(sig(r, 8)), null, r);
        }
        assert.equal(deviceDprCap(sig("Adreno (TM) 619", 2)), 1.5);
        assert.equal(deviceDprCap({ userAgent: SAF(), maxTouchPoints: 5, screenW: 390, screenH: 844, devicePixelRatio: 3, renderer: "Apple GPU" }), null);
        assert.equal(deviceDprCap({ userAgent: WIN, maxTouchPoints: 0, screenW: 1366, screenH: 768, devicePixelRatio: 1, renderer: "Adreno (TM) 506", deviceMemory: 2 }), null);
    });
});
