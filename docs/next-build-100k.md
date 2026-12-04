# Loaf Records: the $100K build (notes for the next session)

What's live now: the 3D trap house is the home on desktop and phones. It has the crate, the
stereo, the new-release display on the counter, the clothing rack, the accessory wall, the TV
with the DVD tower, the black book, the magazine with the crew, and the spray cans. Loudest
Loaf is on the site, the checkout charges real shipping, and PayPal falls back to direct pay.
These notes cover what would take it from great to untouchable, most valuable first.

## 1. Art pass: make it look like a AAA game
- **Hero assets built in Blender:** couch, counter, crate, stereo, CRT, display stand and rack,
  at real sizes and fully textured.
- **Baked lighting:** soft shadows, light bounce and grime in the corners, with the neon and
  tube flicker baked as a second light layer. The single biggest jump from "web 3D" to
  "PS2-classic feel".
- **The homies:** the crew in the room with idle loops (breathing, nodding to the music,
  leaning on the counter), and two behind the counter by the register. Start with 2D cutouts
  from the existing art, then rigged 3D for Loafman and the Oso bear if they earn it.
- **The view through the shutter:** a Brooklyn street outside, with day and night following
  the visitor's clock and street lights at night.
- **High-end visual effects on fast computers only:** bloom on the neon, depth of field in
  close-ups, soft dust in the light.
- **Fan graffiti wall:** a wall where visitors can tag with the spray cans. Tags are moderated
  and saved, which keeps people in the room longer and gives them something to share.

## 2. Sound design
- **Music from the stereo itself:** the sound gets louder as you walk up to it and pans as the
  camera turns.
- **Sound effects:** crates flipping, cases snapping open, hangers sliding, a spray-can rattle
  and hiss, the CRT clicking on, the shutter rolling up.
- **Room tone:** a low hum, a little street noise, and a radiator.
- **A real moving equaliser on the stereo** (desktop only; phones keep the simulated one).

## 3. Commerce that converts
- **Live PayPal keys:** checkout becomes automatic and hands-off.
- **Apple Pay and Google Pay:** one tap on phones.
- **"Packs" (the trap-house theme):** bundles like album plus tee plus sticker at one price,
  sold from the counter.
- **Limited drops:** a countdown on the counter display, plus pre-orders for the next album
  and merch.
- **After the sale:** an order-tracking page, emails at each Printful shipping update, and
  reminder emails for abandoned bags.
- **Cash App album orders in Admin:** these still don't reach Admin today.
- **Sales tax:** decide how to handle it. Printful bills you tax that customers aren't
  charged.
- **Merch close-ups:** fabric detail, size charts with real measurements, and a "fits like"
  note.

## 4. Content you control without code
- **A content system:** releases, crew bios, accolades, press, black book pages, magazine
  articles and videos, all editable by you. Sanity is already installed.
- **Quick wins:** an accolades list in the magazine (still empty, waiting for your
  achievements), solo portraits of Shadow and Oso, and more black book scans.
- **A video premieres "channel" on the TV**, plus the Loaf Films reel and a booking form tied
  to the films packages.

## 5. One look everywhere
- **Inner pages:** restyle Music, Shop, Videos, Black Book and Magazine to match the room's
  design, or turn them into room panels while still sending search engines the full page.
- **Purchase windows:** restyle the album and release purchase windows to the room's style.

## 6. Speed, reach, measurement
- **Real-device testing:** old and new iPhones and budget Androids; aim for a smooth room on a
  3-year-old phone.
- **Smaller downloads:** compressed 3D textures and models, and the room preloaded while the
  intro plays.
- **Analytics per zone:** views, clicks, add-to-bag and paid, so you can see which corner of
  the room sells.
- **Monitoring:** error tracking, uptime monitoring, and automated tests that open the room
  before every deploy.

## 7. SEO and social
- **A share image per album and product**, rendered from the room itself.
- **Search listings:** rich results for albums and products, a video sitemap, and an artist
  page for Rah Tha Ruler and the other collaborators.
- **Shareable views:** every room view gets its own share link and preview image (crate,
  rack, TV, magazine).

## 8. Community
- **Listening parties:** synced playback, where fans in the room see each other as simple
  avatars.
- **Member perks:** VIP members get early access to drops and a hidden shelf in the room.
- **Wishlist and "notify me"** for sold-out sizes.

## 9. Housekeeping
- **Make the full check pass again:** fix the 5 old lint errors (vip/verify, AuthProvider,
  BasicDropdown, CartContext) so `npm run verify` is green.
- **Security:** give album download links their own secret, add rate limits shared across
  servers, and add two-step login for Admin.
- **Clean-up:** remove about 100 MB of unused images and videos from `public/`.

## Waiting on you
- **Vercel settings:** set a new strong `ADMIN_PASSWORD`, and make sure `FROM_EMAIL` is an
  address on your verified email domain so buyers receive their emails.
- **Live PayPal keys:** create a Live app at developer.paypal.com while logged in as Shadow,
  then put its Client ID and Secret in Vercel.
- **Loudest Loaf credits:** are Pepito, Genesis, Dj Rell and Doe featured artists or
  producers? Also, the made-up catalogue number "LR-009-LOUD" can stay or go.
- **Photos:** solo portraits of Shadow The Great and Oso Dope, and more black book images.
