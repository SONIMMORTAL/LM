// Use Printful sync product IDs so renames don't change prices. Shoes hang
// on the accessory wall but count as footwear for tax purposes.
type ClothingKind = "toddlerTee" | "tee" | "jacket" | "hoodie" | "other" | "shoes";
const CLOTHING: Readonly<Partial<Record<number, ClothingKind>>> = {
    391530590: "toddlerTee", // Loaf Bear
    391522739: "toddlerTee", // Lost City

    498444620: "tee", // God is Good oversized
    401419855: "tee", // Commission box
    391525654: "tee", // Lost City heavyweight
    391192180: "tee", // Live from the Dungeon heavyweight
    391353874: "tee", // Knowledge Born box
    391520658: "tee", // Knowledge Born kids
    391615024: "tee", // Jeeps long sleeve

    391575964: "jacket", // Loaf Films shell
    391526526: "jacket", // Loaf Records Champion packable

    498446279: "hoodie", // God is Good hoodie
    401420024: "hoodie", // Commission hoodie
    401419646: "hoodie", // Commission crop hoodie
    391523559: "hoodie", // Lost City oversized hoodie
    391557994: "hoodie", // Loaf Bear oversized hoodie
    391355586: "hoodie", // Black Panther crop hoodie

    391563208: "other", // Loaf Puffer Bears sweatshirt
    391356431: "other", // More Life crop top
    391559749: "other", // Loaf Bear fleece shorts
    391645085: "other", // Lost City skater dress
    391527160: "shoes", // Men's Knowledge Born canvas shoes
    391526245: "shoes", // Women's Knowledge Born canvas shoes
};

const USD: Partial<Record<ClothingKind, number>> = { toddlerTee: 25, tee: 40, jacket: 70, hoodie: 70 };
export const CLOTHING_PRICE_CACHE_KEY = JSON.stringify([CLOTHING, USD]);

/** One USD price across all sizes and colors. Other items keep their variant prices. */
export function clothingPriceUSD(productId: number): number | undefined {
    const kind = CLOTHING[productId];
    return kind ? USD[kind] : undefined;
}

export function isClothingOrFootwear(productId: number): boolean {
    return Object.hasOwn(CLOTHING, productId);
}
