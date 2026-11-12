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
