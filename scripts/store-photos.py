# Suppo photo bot: turns photos dropped in photos/<store-id>/ into small, fast WebP files for the app.
#   python3 scripts/store-photos.py
# For every folder in photos/ (folder name = store id, e.g. "muscle-mecca-stellenbosch"):
#   - images are sorted by file name; a file named cover.* (or the first one) becomes the cover
#   - each image is turned upright, stripped of EXIF/GPS data and saved twice:
#       assets/stores/<id>/<hash>-s.webp   960 px wide, for the cover and gallery thumbnails
#       assets/stores/<id>/<hash>.webp    1800 px wide, for the full-screen gallery
#   - data/stores.json gets "photos": [hash, ...] and "photoBg" (average colour, shown while loading)
#   - the originals are deleted once converted, so the site stays light
# File names are content hashes, so phones can cache them forever.
import hashlib, json, os, sys
from PIL import Image, ImageOps
try:
    import pillow_heif; pillow_heif.register_heif_opener()   # iPhone photos
except ImportError:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, OUT, STORES = os.path.join(ROOT, 'photos'), os.path.join(ROOT, 'assets', 'stores'), os.path.join(ROOT, 'data', 'stores.json')
EXT = ('.jpg', '.jpeg', '.png', '.webp', '.heic', '.avif')
MAX_PHOTOS = 8


def slug(s):
    import re
    return re.sub(r'^-|-$', '', re.sub(r'[^a-z0-9]+', '-', s.lower()))


def save(im, path, width, quality):
    if im.width > width:
        im = im.resize((width, round(im.height * width / im.width)), Image.LANCZOS)
    im.save(path, 'WEBP', quality=quality, method=6)


data = json.load(open(STORES))
by_id = {slug(s['brand'] + ' ' + s['name']): s for s in data['stores']}
changed, problems = 0, []

for folder in sorted(os.listdir(SRC)) if os.path.isdir(SRC) else []:
    d = os.path.join(SRC, folder)
    if not os.path.isdir(d):
        continue
    store = by_id.get(folder)
    files = sorted((f for f in os.listdir(d) if f.lower().endswith(EXT)), key=lambda f: (not f.lower().startswith('cover'), f.lower()))
    if not files:
        continue
    if not store:
        problems.append(f'photos/{folder}: no store with that id (see the list in photos/README.md)')
        continue
    os.makedirs(os.path.join(OUT, folder), exist_ok=True)
    hashes, colours = list(store.get('photos') or []), []
    for f in files:
        p = os.path.join(d, f)
        try:
            im = ImageOps.exif_transpose(Image.open(p)).convert('RGB')
        except Exception as e:
            problems.append(f'photos/{folder}/{f}: could not read ({e})')
            continue
        h = hashlib.sha1(open(p, 'rb').read()).hexdigest()[:10]
        save(im, os.path.join(OUT, folder, h + '-s.webp'), 960, 70)
        save(im, os.path.join(OUT, folder, h + '.webp'), 1800, 78)
        if f.lower().startswith('cover'):
            hashes = [h] + [x for x in hashes if x != h]
        elif h not in hashes:
            hashes.append(h)
        colours.append(im.resize((1, 1), Image.BOX).getpixel((0, 0)))
        os.remove(p)
        print(f'✓ {folder}: {f} → {h}')
    if hashes:
        store['photos'] = hashes[:MAX_PHOTOS]
        c = colours[0] if colours else None
        if c and (files[0].lower().startswith('cover') or 'photoBg' not in store):
            store['photoBg'] = '#%02x%02x%02x' % c
        changed += 1

if changed:
    txt = '{\n "_note": ' + json.dumps(data['_note']) + ',\n "stores": [\n' + ',\n'.join('  ' + json.dumps(s, ensure_ascii=False) for s in data['stores']) + '\n ]\n}\n'
    open(STORES, 'w').write(txt)
print(f'{changed} store(s) updated.')
for p in problems:
    print('! ' + p)
if problems and os.environ.get('GITHUB_STEP_SUMMARY'):
    open(os.environ['GITHUB_STEP_SUMMARY'], 'a').write('### Store photos\n' + '\n'.join('- ' + p for p in problems) + '\n')
sys.exit(1 if problems and not changed else 0)
