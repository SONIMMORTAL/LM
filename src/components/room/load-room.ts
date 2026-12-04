/**
 * The room's one entry point into its chunk. The gate calls it only after deciding "room",
 * so "/" with the room off never downloads three or R3F; calling it early (while the intro
 * film plays) warms the same request.
 */
export const loadRoom = () => import("./RoomExperience");
