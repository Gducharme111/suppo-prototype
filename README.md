# suppo-prototype

Suppo — find every legit supplement store in South Africa. The whole app is `index.html` (served by GitHub Pages).

## Product catalogues (auto-updating)

- `scripts/update-catalogues.mjs` reads each approved brand's own website once a day and saves one small JSON file per brand.
  It understands Shopify, WooCommerce, Magento 2, simple data-file shops, listing pages and schema.org product pages,
  respects `robots.txt`, and goes slowly so it doesn't load the stores' sites.
- `.github/workflows/catalogues.yml` runs it daily (03:17 SA time) and on demand (Actions → *Update store catalogues* → *Run workflow*).
  Results go to the `catalogue-data` branch, which is replaced on every run, so no history or database builds up.
- If a site breaks or suddenly shows far fewer products, the last good copy is kept.
- To add or fix a store's website, edit `scripts/sources.json`. Nothing else needs touching.
- The app loads a brand's file only when someone opens a store's **Products**.
