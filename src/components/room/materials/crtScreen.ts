"use client";
"use no memo";

import { Color, ShaderMaterial, Vector2, type Texture } from "three";
import { CRT } from "@/lib/room/stations";

/**
 * The CRT's glass. One draw call that is, depending on uMode:
 *  0 off: dark glass with the tube's faint grey-green phosphor;
 *  1 static: soft snow on an empty channel, stepped at about 12 fps (uTime is set by the
 *    scene, frozen under reduced motion);
 *  2 picture: uMap fitted into the 4:3 tube (letterboxed if it's wider), as a tube shows it.
 * The lit picture gets fine scanlines that fade out once they'd be smaller than a pixel (no
 * moiré from across the room), a vignette and a slight bloom; it switches on through
 * uPower (the classic bright line opening up). Over all of it, the glass: a Fresnel
 * reflection of a stand-in room (dark floor, lit ceiling, a fluorescent tube's streak) that
 * slides across the bulge as the camera moves, so it reads as curved glass on every tier
 * without an environment map. Not tone mapped: the picture keeps its colours.
 *
 * The geometry's uv is the picture's own: (0, 0) its bottom-left corner, (1, 1) its top-right;
 * the glass reaches a little past it under the bezel.
 */

export interface CrtScreenUniforms {
    uMode: { value: number };
    uMap: { value: Texture | null };
    /** The content's width over height (16:9 video, 4:3 menus) */
    uMapAspect: { value: number };
    uTime: { value: number };
    uPower: { value: number };
    uBright: { value: number };
    uTube: { value: Color };
    uReflect: { value: number };
    /** The picture's size and corner radius in metres, for the rounded mask */
    uPicture: { value: Vector2 };
    uRadius: { value: number };
}

const vertexShader = /* glsl */ `
varying vec2 vUv;
varying vec3 vPosW;
varying vec3 vNormalW;
void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vPosW = world.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const fragmentShader = /* glsl */ `
uniform int uMode;
uniform sampler2D uMap;
uniform float uMapAspect;
uniform float uTime;
uniform float uPower;
uniform float uBright;
uniform vec3 uTube;
uniform float uReflect;
uniform vec2 uPicture;
uniform float uRadius;
varying vec2 vUv;
varying vec3 vPosW;
varying vec3 vNormalW;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float roundedBox(vec2 p, vec2 halfSize, float r) {
    vec2 q = abs(p) - halfSize + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

/** A stand-in for the room the glass reflects: dark floor, dim walls, the lit ceiling and a tube */
vec3 roomReflection(vec3 r) {
    float up = r.y;
    vec3 floorCol = vec3(0.018, 0.017, 0.016);
    vec3 wallCol = vec3(0.05, 0.052, 0.055);
    vec3 ceilCol = vec3(0.11, 0.115, 0.12);
    vec3 col = mix(floorCol, wallCol, smoothstep(-0.35, 0.05, up));
    col = mix(col, ceilCol, smoothstep(0.15, 0.7, up));
    // A fluorescent tube somewhere up and to the left of the set
    float tube = exp(-pow((up - 0.52) / 0.05, 2.0)) * smoothstep(0.55, 0.0, abs(r.x + 0.35));
    col += vec3(0.75, 0.86, 0.95) * tube * 0.9;
    // The pale wall of the room in front of the screen, a broad soft patch
    col += vec3(0.035, 0.035, 0.034) * exp(-pow(up / 0.35, 2.0)) * smoothstep(0.9, 0.2, abs(r.x));
    return col;
}

void main() {
    vec2 c = vUv - 0.5;
    vec2 p = c * uPicture;
    float d = roundedBox(p, uPicture * 0.5, uRadius);
    float aa = fwidth(d) * 1.2 + 1e-5;
    float mask = 1.0 - smoothstep(-aa, aa, d);

    // Switching on: the picture opens from a bright line in the middle
    float open = clamp(uPower, 0.0, 1.0);
    float squash = max(open, 0.012);
    vec2 pc = vec2(c.x, c.y / squash);
    float inside = step(abs(pc.y), 0.5) * mask;
    vec2 puv = pc + 0.5;

    vec3 picture = vec3(0.0);
    if (uMode == 1) {
        // Soft snow: two noise scales, stepped in time, a slow rolling band
        vec2 cell = floor(puv * vec2(200.0, 150.0));
        float t = floor(uTime * 12.0);
        float n = hash12(cell + vec2(t * 17.0, t * 31.0));
        float n2 = hash12(floor(puv * vec2(70.0, 52.0)) + vec2(t * 7.0, t * 3.0));
        float snow = mix(n, n2, 0.35);
        float band = 0.82 + 0.18 * smoothstep(0.0, 0.25, fract(puv.y * 0.8 - uTime * 0.21));
        picture = vec3(0.86, 0.9, 1.0) * (0.12 + 0.42 * snow) * band;
    } else if (uMode == 2) {
        // Fit the content into the 4:3 tube; wider content gets bars above and below
        float tubeAspect = uPicture.x / uPicture.y;
        vec2 fit = vec2(1.0);
        if (uMapAspect > tubeAspect) fit.y = tubeAspect / uMapAspect;
        else fit.x = uMapAspect / tubeAspect;
        // Overscanned like a real tube: the picture's edge tucks under the bezel
        vec2 suv = (puv - 0.5) / (fit * 1.06) + 0.5;
        float within = step(0.0, suv.x) * step(suv.x, 1.0) * step(0.0, suv.y) * step(suv.y, 1.0);
        picture = texture2D(uMap, clamp(suv, 0.0, 1.0)).rgb * within;
    }
    // Scanlines, only where they're bigger than a pixel
    float lines = 240.0;
    float lineWidth = fwidth(vUv.y * lines);
    float scan = 1.0 - 0.16 * (1.0 - smoothstep(0.25, 0.7, lineWidth)) * (0.5 + 0.5 * cos(vUv.y * lines * 6.2831853));
    float vignette = 1.0 - dot(c, c) * 0.9;
    picture *= scan * vignette * uBright;
    // A little bloom lifts the brights
    picture += picture * picture * 0.25;
    // The line itself glows while it opens
    if (uMode != 0) picture += vec3(0.6, 0.7, 0.8) * (1.0 - smoothstep(0.0, 0.25, open)) * smoothstep(0.02, 0.0, abs(c.y)) * mask;
    picture *= inside;

    // The glass: phosphor tint when dark, plus the room in it
    vec3 tube = uTube * (0.55 + 0.45 * (1.0 - length(c) * 1.2));
    vec3 V = normalize(cameraPosition - vPosW);
    vec3 N = normalize(vNormalW);
    vec3 R = reflect(-V, N);
    float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 reflection = roomReflection(R) * (0.12 + fresnel * 1.3) * uReflect;
    // The bulged glass catches a soft window of light in its upper left that slides a little as
    // you move, so the curve reads even head on
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), N));
    vec3 upward = cross(N, right);
    vec2 slide = vec2(dot(R, right), dot(R, upward));
    vec2 hc = (c - vec2(-0.2, 0.17) - slide * 0.12) / vec2(0.17, 0.1);
    reflection += vec3(0.05, 0.055, 0.06) * exp(-dot(hc, hc)) * uReflect;
    // A lit picture washes the reflection out
    float lum = dot(picture, vec3(0.299, 0.587, 0.114));
    reflection *= 1.0 - clamp(lum * 1.4, 0.0, 0.7);

    gl_FragColor = vec4(tube * (1.0 - clamp(lum * 2.0, 0.0, 1.0)) + picture + reflection, 1.0);
    #include <colorspace_fragment>
}
`;

/** The glass material; dispose it with the TV */
export function createCrtScreenMaterial(): ShaderMaterial & { uniforms: CrtScreenUniforms } {
    const uniforms: CrtScreenUniforms = {
        uMode: { value: 0 },
        uMap: { value: null },
        uMapAspect: { value: 4 / 3 },
        uTime: { value: 0 },
        uPower: { value: 1 },
        uBright: { value: 1 },
        // The unlit phosphor: dark, so the glass round a picture reads as the tube, not a grey mat
        uTube: { value: new Color(0.009, 0.0115, 0.011) },
        uReflect: { value: 1 },
        uPicture: { value: new Vector2(CRT.screen.width, CRT.screen.height) },
        uRadius: { value: CRT.screen.cornerRadius },
    };
    const material = new ShaderMaterial({ uniforms: uniforms as unknown as ShaderMaterial["uniforms"], vertexShader, fragmentShader, toneMapped: false });
    material.name = "crt-screen";
    return material as ShaderMaterial & { uniforms: CrtScreenUniforms };
}
