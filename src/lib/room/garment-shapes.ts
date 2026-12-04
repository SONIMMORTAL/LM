/**
 * The rack's shape fields: one small picture per garment (public/room/merch/<id>/shape.png,
 * 180 × 200, laid over the 720 × 800 render frame) made from the outline
 * of every colour's front render, and what was measured from it. Written by
 * scripts/room/garment-shapes.mts: change the script and run it again rather than editing
 * this file.
 *
 *  - R: the distance to the outline, 1 at `distScale` of the frame's width (clamped)
 *  - G: the volume: the square root of a Poisson solution over the outline (round across a
 *    strip, a dome over a disc), 1 at the deepest point; the hem is open, so the body keeps its
 *    depth down to it
 *  - B: the outline blurred, for the shadow the garment throws on the wall
 *
 * Fractions are of the frame (top-left origin): `top`/`bottom`/`shoulder` of its height,
 * the rest of its width. Pure data with relative imports, so node's test runner can load it.
 */

export interface GarmentShape {
    shape: string;
    top: number;
    bottom: number;
    left: number;
    right: number;
    shoulder: number;
    neckHalf: number;
    chestHalf: number;
    maxDist: number;
    distScale: number;
    hood: boolean;
}

/** The shape picture's size, in pixels */
export const SHAPE_FIELD = { width: 180, height: 200 } as const;

export const GARMENT_SHAPES: Readonly<Record<number, GarmentShape>> = {
    391192180: {"shape":"/room/merch/391192180/shape.png","top":0.115,"bottom":0.875,"left":0.0333,"right":0.9667,"shoulder":0.195,"neckHalf":0.1528,"chestHalf":0.4028,"maxDist":0.2935,"distScale":0.1,"hood":false},
    391353874: {"shape":"/room/merch/391353874/shape.png","top":0.115,"bottom":0.85,"left":0.0389,"right":0.9667,"shoulder":0.18,"neckHalf":0.1556,"chestHalf":0.4056,"maxDist":0.3133,"distScale":0.1,"hood":false},
    391355586: {"shape":"/room/merch/391355586/shape.png","top":0.06,"bottom":0.69,"left":0.0111,"right":0.9889,"shoulder":0.34,"neckHalf":0.1333,"chestHalf":0.4528,"maxDist":0.2639,"distScale":0.1,"hood":true},
    391356431: {"shape":"/room/merch/391356431/shape.png","top":0.115,"bottom":0.655,"left":0.0333,"right":0.9667,"shoulder":0.165,"neckHalf":0.1778,"chestHalf":0.4472,"maxDist":0.2696,"distScale":0.1,"hood":false},
    391520658: {"shape":"/room/merch/391520658/shape.png","top":0.115,"bottom":0.71,"left":0.1389,"right":0.8611,"shoulder":0.15,"neckHalf":0.1139,"chestHalf":0.3139,"maxDist":0.225,"distScale":0.1,"hood":false},
    391522739: {"shape":"/room/merch/391522739/shape.png","top":0.115,"bottom":0.705,"left":0.1389,"right":0.8611,"shoulder":0.16,"neckHalf":0.1389,"chestHalf":0.3139,"maxDist":0.214,"distScale":0.1,"hood":false},
    391523559: {"shape":"/room/merch/391523559/shape.png","top":0.06,"bottom":0.945,"left":0.1444,"right":0.8556,"shoulder":0.3,"neckHalf":0.1194,"chestHalf":0.3139,"maxDist":0.3288,"distScale":0.1,"hood":true},
    391525654: {"shape":"/room/merch/391525654/shape.png","top":0.115,"bottom":0.875,"left":0.0333,"right":0.9667,"shoulder":0.195,"neckHalf":0.1528,"chestHalf":0.4028,"maxDist":0.2935,"distScale":0.1,"hood":false},
    391526526: {"shape":"/room/merch/391526526/shape.png","top":0.06,"bottom":0.945,"left":0.1,"right":0.9,"shoulder":0.3,"neckHalf":0.1139,"chestHalf":0.325,"maxDist":0.349,"distScale":0.1,"hood":true},
    391530590: {"shape":"/room/merch/391530590/shape.png","top":0.115,"bottom":0.685,"left":0.1389,"right":0.8611,"shoulder":0.14,"neckHalf":0.1444,"chestHalf":0.3306,"maxDist":0.2359,"distScale":0.1,"hood":false},
    391557994: {"shape":"/room/merch/391557994/shape.png","top":0.06,"bottom":0.945,"left":0.1444,"right":0.8556,"shoulder":0.3,"neckHalf":0.1194,"chestHalf":0.3139,"maxDist":0.3288,"distScale":0.1,"hood":true},
    391559749: {"shape":"/room/merch/391559749/shape.png","top":0.125,"bottom":0.695,"left":0.1667,"right":0.8333,"shoulder":0.13,"neckHalf":0.2167,"chestHalf":0.275,"maxDist":0.213,"distScale":0.1,"hood":false},
    391563208: {"shape":"/room/merch/391563208/shape.png","top":0.115,"bottom":0.915,"left":0.0333,"right":0.9667,"shoulder":0.185,"neckHalf":0.1611,"chestHalf":0.3861,"maxDist":0.4002,"distScale":0.1,"hood":false},
    391575964: {"shape":"/room/merch/391575964/shape.png","top":0.115,"bottom":0.805,"left":0.0389,"right":0.9611,"shoulder":0.24,"neckHalf":0.1083,"chestHalf":0.3194,"maxDist":0.3417,"distScale":0.1,"hood":true},
    391615024: {"shape":"/room/merch/391615024/shape.png","top":0.115,"bottom":0.72,"left":0.0333,"right":0.9667,"shoulder":0.205,"neckHalf":0.1611,"chestHalf":0.4028,"maxDist":0.2306,"distScale":0.1,"hood":true},
    391645085: {"shape":"/room/merch/391645085/shape.png","top":0.115,"bottom":0.945,"left":0.2556,"right":0.75,"shoulder":0.12,"neckHalf":0.1444,"chestHalf":0.1778,"maxDist":0.2119,"distScale":0.1,"hood":false},
    401419646: {"shape":"/room/merch/401419646/shape.png","top":0.06,"bottom":0.69,"left":0.0111,"right":0.9889,"shoulder":0.34,"neckHalf":0.1333,"chestHalf":0.4528,"maxDist":0.2639,"distScale":0.1,"hood":true},
    401419855: {"shape":"/room/merch/401419855/shape.png","top":0.115,"bottom":0.85,"left":0.0389,"right":0.9667,"shoulder":0.18,"neckHalf":0.1556,"chestHalf":0.4056,"maxDist":0.3133,"distScale":0.1,"hood":false},
    401420024: {"shape":"/room/merch/401420024/shape.png","top":0.06,"bottom":0.945,"left":0.1722,"right":0.8278,"shoulder":0.31,"neckHalf":0.1083,"chestHalf":0.2528,"maxDist":0.274,"distScale":0.1,"hood":true},
    498444620: {"shape":"/room/merch/498444620/shape.png","top":0.115,"bottom":0.83,"left":0.0389,"right":0.9611,"shoulder":0.17,"neckHalf":0.1556,"chestHalf":0.4028,"maxDist":0.2696,"distScale":0.1,"hood":false},
    498446279: {"shape":"/room/merch/498446279/shape.png","top":0.06,"bottom":0.945,"left":0.1111,"right":0.8889,"shoulder":0.315,"neckHalf":0.1139,"chestHalf":0.3528,"maxDist":0.3376,"distScale":0.1,"hood":true},
};

export function garmentShape(productId: number): GarmentShape | null {
    return GARMENT_SHAPES[productId] ?? null;
}
