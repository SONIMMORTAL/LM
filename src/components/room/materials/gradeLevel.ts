"use client";

/**
 * How strongly the High look's grade pass grades this frame (scene/PostFX GradeRenderer writes it
 * before each render): 0…1, or −1 when no grade pass is drawing (Mid, Low, phones without it,
 * ?bake=0). A uniform object, shared by reference with the materials that have to come through
 * the pass unchanged (cashier/material: the owner's character), so they follow the grade's fade
 * between views with no React render and no frame of their own.
 */
export const roomGradeLevel = { value: -1 };
