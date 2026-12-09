/**
 * The archive, in the order it's read — through the book, and left to right,
 * top to bottom across the wall.
 *
 * Files live in public/gallery, processed from the phone exports: orientation
 * baked in, every bit of metadata (GPS included) stripped, long edge capped at
 * 2000px. Originals are kept out of the repo in local-assets/gallery-originals.
 * `blur` is a 12px webp of the same frame for the placeholder while it loads.
 *
 * Captions are what someone would scrawl under the print; alt text describes
 * what's in the frame without inventing names or places. A new print added
 * here shows up in the book straight away, and on the wall along the bottom
 * until it's given a spot in PasteUpWall's PLACEMENTS.
 */
export interface GalleryPrint {
    id: string;
    src: string;
    alt: string;
    caption: string;
    width: number;
    height: number;
    blur: string;
}

export const galleryPrints: GalleryPrint[] = [
    {
        id: "trailer-dusk",
        src: "/gallery/trailer-dusk.jpg",
        alt: "A writer up a stepladder painting a big blue and magenta piece along the side of a trailer at dusk",
        caption: "Trailer, at dusk",
        width: 2000,
        height: 1500,
        blur: "data:image/webp;base64,UklGRlYAAABXRUJQVlA4IEoAAADwAQCdASoMAAkAA4BaJagCdADcrDDX9QAA/grDXXq229U+eB1bkoTTY+PKV9GeW5qMcM4MybvUn4ZRQ5Q+IzUR2D02tEMvrgAAAA==",
    },
    {
        id: "trailer-night",
        src: "/gallery/trailer-night.jpg",
        alt: "The same trailer piece after dark under work lights, a character painted at one end and a pickup truck at the other",
        caption: "Same wall, after dark",
        width: 2000,
        height: 1500,
        blur: "data:image/webp;base64,UklGRlAAAABXRUJQVlA4IEQAAADwAQCdASoMAAkAA4BaJbAC7ADhcpNgCgAA/oo1STuv/1HEH44Qq7EbmeNaukKkZeynI0yU6GkTSdMxy4kjnXwauAAAAA==",
    },
    {
        id: "hallway-record",
        src: "/gallery/hallway-record.jpg",
        alt: "Three men in a hallway, one holding up a record sleeve and another a white-label twelve-inch",
        caption: "Record in hand",
        width: 1320,
        height: 1786,
        blur: "data:image/webp;base64,UklGRogAAABXRUJQVlA4IHwAAACwAgCdASoMABAAA4BaJYgCdIHAgqyt8W3DN9e/sAAA/ubQZGeHUtfxuLcid6XfzmWzZM9+eZkEwpAZ0j7NKd53beMvegHRJnrfFvAZLAXJmoU8rVZbbiU9tBT374JycYO+bhQ14tByLpaYRfHydBtU8GpzFUyZgXWtAAAA",
    },
    {
        id: "blackbook-spread",
        src: "/gallery/blackbook-spread.jpg",
        alt: "A blackbook open to a two-page spread of black marker throw-ups and characters over yellow",
        caption: "Blackbook, full spread",
        width: 2000,
        height: 1465,
        blur: "data:image/webp;base64,UklGRlYAAABXRUJQVlA4IEoAAABQAgCdASoMAAkAA4BaJbACdLoAAnaRSx7YuAAA/moBFUmZmLe8R9AB2jqrlyG42K8h3xjOf2sQv/ylfOPWbkB+cYKPFibI3UgAAA==",
    },
    {
        id: "blackbook-spray-character",
        src: "/gallery/blackbook-spray-character.jpg",
        alt: "A blackbook open on a bedspread to a page of black marker wildstyle letters, a character in a checkered cap spraying a can marked C., MMXVI in the corner and a handstyle tag along the bottom",
        caption: "Checkered cap, can up",
        width: 2000,
        height: 1500,
        blur: "data:image/webp;base64,UklGRk4AAABXRUJQVlA4IEIAAADQAQCdASoMAAkAA4BaJZQCdAD0f7e0oAD+7R7pzZAyjiCmGXWdZLYccUlZOkyjdvC6H/YMNUFUmtmwt4FhDo2AAAA=",
    },
    {
        id: "dj-set",
        src: "/gallery/dj-set.jpg",
        alt: "A DJ in glasses and a cap behind a controller, a second man at the mic, roses projected on the red curtain behind them",
        caption: "On the decks",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRlQAAABXRUJQVlA4IEgAAAAQAgCdASoMABAAA4BaJbACdAD0Yar9NdgAAP7loJZ9ZlYbpXRKncLORHL4NzE3pZBPX58j9+eyX4hP/5LAXGfZ+aIVyhLSgAA=",
    },
    {
        id: "noxer-canvas",
        src: "/gallery/noxer-canvas.jpg",
        alt: "Painting on canvas of four masked characters holding spray cans, a roller and an extinguisher above orange bubble letters",
        caption: "On canvas",
        width: 1320,
        height: 1033,
        blur: "data:image/webp;base64,UklGRmAAAABXRUJQVlA4IFQAAADwAQCdASoMAAkAA4BaJbACdDBHQWbwX+wA/r4bjxde4LJl34/d05dbx2hMHDABkYLAtjnZNgJ1XOc1dNTvwb7kNDDmh/qZT5IjNtp32x0nRBuAAAA=",
    },
    {
        id: "box-truck-ladder",
        src: "/gallery/box-truck-ladder.jpg",
        alt: "A box truck being painted at night, one writer up an orange ladder while people walk past",
        caption: "Box truck, night shift",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRmoAAABXRUJQVlA4IF4AAAAwAgCdASoMABAAA4BaJZgCsH8AGBT21eProAD++FMoEdfFxyDT+yB6ohylLNZuFDPzalxB7J4HK9FR/buu/2jVBSXavXOT4SGqgPnY3wh6AwiCMs7SaGR1StCLgAAA",
    },
    {
        id: "box-truck-portrait",
        src: "/gallery/box-truck-portrait.jpg",
        alt: "Two men standing in front of the painted box truck, spray cans lined up on the ground beside them",
        caption: "In front of the truck",
        width: 1495,
        height: 2000,
        blur: "data:image/webp;base64,UklGRn4AAABXRUJQVlA4IHIAAAAwAgCdASoMABAAA4BaJbACdAD8LjxRv7kpwAD7pU2xnt0T8fWSpjMhmHKINTVIczqej5kugj9ihHd72FPdgVphlFf0D0h/BCaoqWlXSQ0SIjuQn1SdgFC+0OypMB9L7WOyq5S8TNWyB7SJkSN6gR2AAAA=",
    },
    {
        id: "loaf-muzik-truck",
        src: "/gallery/loaf-muzik-truck.jpg",
        alt: "A painter in a hood, back to the camera, at the side of a white box truck painted LOAF MUZIK in orange, light blue and yellow letters over purple clouds",
        caption: "LOAF MUZIK, going up",
        width: 1302,
        height: 1128,
        blur: "data:image/webp;base64,UklGRmwAAABXRUJQVlA4IGAAAABQAgCdASoMAAoAA4BaJYgCdAEPDw6It/nldQAA/uu80rCTOthn/b5bqulkJoanrDASp4qhblgT+uadxKB0gRNwiWUUaxrCaQSFHEPGWsf0xbksncB8oC58jZDHn9YAAAA=",
    },
    {
        id: "loaf-muzik-truck-face",
        src: "/gallery/loaf-muzik-truck-face.jpg",
        alt: "Close up of the LOAF MUZIK truck: a yellow character face over orange and light blue letters outlined in dark blue, a wooden stepladder against the side",
        caption: "LOAF MUZIK, up close",
        width: 1320,
        height: 1371,
        blur: "data:image/webp;base64,UklGRmoAAABXRUJQVlA4IF4AAACQAgCdASoMAAwAA4BaJYgCdH8Ab4A7aQLaWh/EgAD+4NnRqr8duowbaJOFadAm7bFwAL42u2j9VZ1chbNAJ86ANkgxXVZwNWbcCUtlpLwFGQeCjYZyZB4QmKoIAAAA",
    },
    {
        id: "abandoned-building",
        src: "/gallery/abandoned-building.jpg",
        alt: "An abandoned brick building with white and purple pieces either side of an empty upper doorway, tags and writing along the ledge below, trees growing in front",
        caption: "Round the doorway",
        width: 1320,
        height: 1312,
        blur: "data:image/webp;base64,UklGRlQAAABXRUJQVlA4IEgAAADQAQCdASoMAAwAA4BaJZwAAxamZxswAADOHuPoSo6/GIrUdwKv0y0ryRhVhDHTt/SD+yzz7sbGw9RH8vrGAjcv1VAmzeCgAAA=",
    },
    {
        id: "rooftop-throwies",
        src: "/gallery/rooftop-throwies.jpg",
        alt: "Black outline throw-ups across a pale wall on a rooftop",
        caption: "Rooftop throwies",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRmIAAABXRUJQVlA4IFYAAACwAQCdASoMABAAA4BaJZwAAsaUb5ZwAP7GB6EWJOuio2qHWCdPfWU/AHoPDyNf3iQ2iBPRM2nViPDPMYrOLiNG44I3mYxLr/iTFlSO76llhUEqgjdAAA==",
    },
    {
        id: "rooftop-razor-wire",
        src: "/gallery/rooftop-razor-wire.jpg",
        alt: "Rooftop walls covered in yellow, red and teal pieces, coils of razor wire along the top and blue sky and clouds behind",
        caption: "Under the razor wire",
        width: 612,
        height: 612,
        blur: "data:image/webp;base64,UklGRm4AAABXRUJQVlA4IGIAAAAQAgCdASoMAAwAA4BaJbACdAEfUcAz8w6AAP7ro82mgDQ56xyUpl7DyfdFntgMPbG2UPpnB8BbN06JtYND5zoM1/45uQy6qEKPuD2hPTxeyNqWn2HX9cUIeH2AFD6hqcAAAA==",
    },
    {
        id: "camo-letters-night",
        src: "/gallery/camo-letters-night.jpg",
        alt: "Camouflage-filled letters with red drips across a brick wall, at night",
        caption: "Camo letters, at night",
        width: 720,
        height: 720,
        blur: "data:image/webp;base64,UklGRlAAAABXRUJQVlA4IEQAAADwAQCdASoMAAwAA4BaJYwC7AEf2Ldaw4AA/ojbPAth/eTjpBJPQqHIFsCimiDGvO8v2niT/ck4x2+9OLq2eYP52OAAAA==",
    },
    {
        id: "blackbook-extra-ketchup",
        src: "/gallery/blackbook-extra-ketchup.jpg",
        alt: "Blackbook page with red, yellow and purple marker pieces around an Extra Ketchup sticker",
        caption: "Extra Ketchup page",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRnwAAABXRUJQVlA4IHAAAAAQAgCdASoMABAAA4BaJbACdADhfqACoH6AAPxn1hZr/ZyLH4jlPBdIXhowlX+M4CfukcLi144A6yovaxcu3cfkyJLtiJy+igd73fYOM7Qpr8G4bUkJZBa6r4z5n6M92o4aLccMl+EzsDYUo+VvvSAA",
    },
    {
        id: "blackbook-portrait-piece",
        src: "/gallery/blackbook-portrait-piece.jpg",
        alt: "Blackbook page of pink and red dripping letters with a drawn portrait sitting on top of the first one",
        caption: "Portrait piece",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRl4AAABXRUJQVlA4IFIAAADwAQCdASoMABAAA4BaJbAC7ADhALDyogAA/agm5W1QQBmOHo3wqEZ9MR20lAGK+H/2jF9od26QfmTKSG0sRPuVtvzKmIs9t1efhkSywop/TkAA",
    },
    {
        id: "blackbook-crown-outlines",
        src: "/gallery/blackbook-crown-outlines.jpg",
        alt: "Blackbook page of pen outline pieces, small crowns and the number 125 drawn in among the letters",
        caption: "Crowns and outlines",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRkgAAABXRUJQVlA4IDwAAACwAQCdASoMABAAA4BaJZwAAjq+P5Y0APuWXW8BCFRED6FGHnAaLA37jA131VEK5Rktx80KNBIJj3i4AAA=",
    },
    {
        id: "blackbook-marker-letters",
        src: "/gallery/blackbook-marker-letters.jpg",
        alt: "Blackbook page of two marker pieces in red, yellow and blue, drawn at a slant across the paper",
        caption: "Red, yellow and blue",
        width: 1040,
        height: 1319,
        blur: "data:image/webp;base64,UklGRoQAAABXRUJQVlA4IHgAAABwAgCdASoMAA8AA4BaJbACdAYsPqc570RmBIAAAP5Jpds0/sOJyHWIiNHvFCS+3JFbWSjSMqTo1dZBYjcOCJ9Vd/bdqZ1RSMUX3P7Xt6qSizLsTY/YFGrP4T+1lGKR5bZosZp+3L5Y54WnHdfyUi8oAcWoQeguAAA=",
    },
    {
        id: "loaf-crew-carry",
        src: "/gallery/loaf-crew-carry.jpg",
        alt: "Illustration of four kids in caps, hoodies and baggy jeans running with giant camo-print LOAF letters on their backs",
        caption: "The crew carrying LOAF",
        width: 1830,
        height: 846,
        blur: "data:image/webp;base64,UklGRkgAAABXRUJQVlA4IDwAAACwAQCdASoMAAYABABoJZwAApySmm7AAP7YH9ModfnQKIGcRaAzTdWBhf8x6LOWnQR8DXKQ7bD+fZJ4AAA=",
    },
    {
        id: "loaf-outline-sketch",
        src: "/gallery/loaf-outline-sketch.jpg",
        alt: "Black ink sketch of 3D bubble-letter outlines spelling LOAF, more letters starting around the edges of the page",
        caption: "LOAF outlines",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRjYAAABXRUJQVlA4ICoAAACwAQCdASoMABAABABoJZQC7AD1bP2OAP4+2bBRyfEeA9dpDWQjpXamAAA=",
    },
    {
        id: "loaf-face-sketch",
        src: "/gallery/loaf-face-sketch.jpg",
        alt: "Black ink sketch of LOAF in bubble letters, the O drawn as a face with star eyes and a chain hanging under it",
        caption: "LOAF, with a face",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRkAAAABXRUJQVlA4IDQAAADQAQCdASoMABAABABoJYwC7ADbafhRAAD+WgHO+pOP4OayxVS/vNnvV0ox++uFr79ogAAA",
    },
    {
        id: "areo-clown",
        src: "/gallery/areo-clown.jpg",
        alt: "Marker sketch of a red-haired clown with a big red nose and a ruffled collar, AREO tags written around it",
        caption: "Clown, in marker",
        width: 1209,
        height: 880,
        blur: "data:image/webp;base64,UklGRl4AAABXRUJQVlA4IFIAAADwAQCdASoMAAkABABoJZgCdADdJ42R6TgA4lz2LwswN0PQWDCVOwYfQLzxa34ecYFLKuVgqnMZMVYayevwAQhWWTnsOlDQtJiJWCl2pqluAAAA",
    },
    {
        id: "blackbook-graveyard",
        src: "/gallery/blackbook-graveyard.jpg",
        alt: "Blackbook page of blue and pink letters above and below a dripping black-and-white character climbing out of a tomb in a graveyard, stickers and markers beside it",
        caption: "Graveyard page",
        width: 921,
        height: 1720,
        blur: "data:image/webp;base64,UklGRoQAAABXRUJQVlA4IHgAAAAQBACdASoMABYAPxFysFAsJqSisAgBgCIJbACdH8ACQx2MX7BrOcJVYAD+Wp+X7k19Qsgs8aLqNSFMILq6phu7HHP42sqMzm005RjSVSTuYUX03P8x4ZIyEOkwqX3HDoy0uVgDTEdcSx4Z4kItKqa+F3FyovdAHAA=",
    },
    {
        id: "box-truck-spider",
        src: "/gallery/box-truck-spider.jpg",
        alt: "A box truck painted with a black-suited spider hero leaping across blue and red letters, a yellow burst reading Meanwhile in Gotham",
        caption: "Box truck, Meanwhile in Gotham",
        width: 1500,
        height: 2000,
        blur: "data:image/webp;base64,UklGRngAAABXRUJQVlA4IGwAAABwAgCdASoMABAABABoJbACdAYuvqyrHibvSLkAAP7e6SxzTxThbsVdBrr8E1O0ZlX9+53jqvCyQmSwlhgKAy3aSstKqej6vQnG8LkjzZVNngdDbS6IHl1NlvgEDMfKkCYIPX2dWRly6sLDAAA=",
    },
];
