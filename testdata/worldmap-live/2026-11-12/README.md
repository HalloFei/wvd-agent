# Live world-map label crops (2026-11-12)

Source screenshots: shot-a.png, shot-b.png, shot-c.png (cropped by the operator).

Assumed zoom levels, to be confirmed in the live run:
- shot-a = level 2 (max zoom-in)
- shot-b = level 1 (middle)
- shot-c = level 0 (max zoom-out)

The label banners are screen-space art: measured crop heights are 34-35 px in all three
levels, so nameScaleMode = 'fixed' and nameScaleAtLevel0 = 1 for these labels. The node
icons scale with the map and are not cut here (ffxi-gcn and vnh already have captured
level-1/2 icon art; mage-trial does not).

labels/manifest.json holds each crop's id, label, level, source rectangle, PNG file and
the grayscale bytes (base64) ready for a MatchTemplate. labels/contact.png is the visual
contact sheet.

Catalogue integration is not automatic yet: SiteTemplate.nameAtlas needs the label's
atlas top-left, and these crops do not carry full-frame coordinates. The next measurement
is the icon-to-label screen vector in a known-level full frame, divided by that level's
factor, or an atlas-anchored capture from the operator.

mage-trial (法师的试炼) is not in WORLD_MAP_SITES; it is kept as an unnamed label
sample until its atlas id is known.

## FFXI zoom2 circle measurement (new shot, 2026-11-12)

Source: ffxi-zoom2-circle.png (251x246), with the full atlas context
atlas-around-a.png (crop of world-map.jpg around (980,482), 2x for viewing).

- Label band 北穿幽冥城: x 56-213, y 190-223; centre (134.5, 206.5).
- White circle (fit to the outer ring, cursor excluded): centre (134.5, 110.1),
  radius 98.2 px.
- Site circle relative to the label centre: (0, -96.4) px; radius 98.2 px.
- At the zoom2 factor 2.4: (0, -40.2) atlas px; radius 40.9 atlas px.
- Tap rule: tap anywhere inside the white circle; the centre is always safe.
  The diamond is a marker, not the hit target. Tap offset from the circle
  centre is 0; the pair region and the tap region are the same site circle.

The white circle is assumed to be the site hit region and to scale with the
map (the label art is fixed). L1/L0 values are predicted by the factor and
still need one confirming shot each.
