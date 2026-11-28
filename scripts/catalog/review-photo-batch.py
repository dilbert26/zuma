"""Contactos de recortes de páginas ya extraídas. No ejecuta OCR ni interpreta precios."""
import argparse
import hashlib
import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageOps


def main(plan_file):
    root = Path(__file__).resolve().parents[2]
    plan = json.loads(plan_file.read_text(encoding='utf-8'))
    inventory = json.loads((root/'output/catalog-import/c18-2026/inventory.json').read_text(encoding='utf-8'))
    assert inventory['manifestSha256'] == plan['baseManifestSha256']
    ledger = json.loads((root/'data/catalogs/c18-2026/page-review.json').read_text(encoding='utf-8'))
    out = root/'output/catalog-import/c18-2026/photo-batches'/plan_file.stem
    out.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 16)
    cells = []
    for entry in plan['entries']:
        matches = [i for i in inventory['items'] if i['brand']==entry['brand'] and i['code']==entry['code']]
        assert len(matches)==1 and matches[0]['review']['state']=='verified', f"Referencia no inequívoca: {entry['brand']} {entry['code']}"
        item = matches[0]
        assert any(s['page']==entry.get('identityPage',entry['page']) for s in item['sources'])
        if entry['page'] not in [s['page'] for s in item['sources']]:
            assert entry.get('identityPage') and entry.get('note'), 'La asociación entre páginas requiere justificación explícita'
        original = root/f"tmp/pdfs/c18-2026-originals/{entry['brand']}/page-{entry['page']:03}.jpeg"
        page = next(p for p in ledger if p['brand']==entry['brand'] and p['page']==entry['page'])
        assert hashlib.sha256(original.read_bytes()).hexdigest()==page['originalSha256']
        with Image.open(original) as image:
            x,y,w,h = entry['crop']
            assert x>=0 and y>=0 and w>0 and h>0 and x+w<=image.width and y+h<=image.height
            crop = image.crop((x,y,x+w,y+h))
            if entry.get('polygon'):
                polygon=entry['polygon']
                assert 3<=len(polygon)<=64 and all(0<=a<=w and 0<=b<=h for a,b in polygon)
                mask=Image.new('L',(w,h),0)
                ImageDraw.Draw(mask).polygon([tuple(p) for p in polygon],fill=255)
                crop=crop.convert('RGBA')
                crop.putalpha(mask)
            crop.save(out/f"{entry['brand']}-{entry['code']}.png")
            cell = Image.new('RGB',(300,430),'#fff9f5')
            rendered = ImageOps.contain(crop,(290,350))
            cell.paste(rendered,((300-rendered.width)//2,65+(350-rendered.height)//2),rendered if rendered.mode=='RGBA' else None)
            draw=ImageDraw.Draw(cell)
            draw.text((8,6),f"{entry['brand']} {entry['code']} · p.{entry['page']}",font=font,fill='#5d2343')
            draw.text((8,27),item['name'][:32],font=font,fill='black')
            cells.append(cell)
    for start in range(0,len(cells),12):
        selected=cells[start:start+12]
        sheet=Image.new('RGB',(1200,430*((len(selected)+3)//4)),'white')
        for i,cell in enumerate(selected):
            sheet.paste(cell,((i%4)*300,(i//4)*430))
        sheet.save(out/f'review-{start:03}.jpg',quality=95)
    print(json.dumps({'candidates':len(cells),'contactSheets':(len(cells)+11)//12}))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plan',type=Path)
    main(parser.parse_args().plan)
