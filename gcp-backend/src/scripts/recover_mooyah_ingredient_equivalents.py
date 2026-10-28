"""Reviewed ingredient equivalents, NOT identical manufacturer products.

Generate a provenance-backed delta for the staging product importer. Never fuzzy
match at runtime, invent densities, modify portions, or use another price year.
The explicit SKU/pack review below is based on the original 2025 purchase rows.
"""
import argparse
import csv
import hashlib
import json
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path('scratch/cogs/Product Analysis-1792081554868.csv')
SOURCE_SHA = 'ac3add88cacaccb982238177524e13d42ccd28a94731af1722bce3fa79196c4a'
SUPPLIERS = {'B': 'Ben E. Keith', 'G': 'Gordon Food Service', 'S': 'Shamrock Foods'}
# ingredient: (supplier code, SKU, exact invoice pack, optional costing pack).
# Equivalence is an explicitly marked estimate awaiting Operations review.
RULES = {
 '1010': [('B','394634','24 x 3.2 OZ','24 x 1 EA'),('G','213531','24 x 3.2 OZ','24 x 1 EA'),('S','3114851','1 x 24 PK','24 x 1 EA')],
 '1011': [('B','156970','9 x .5 GAL',None),('G','449131','12 x 1 QT',None),('G','245522','9 x 0.5 GA',None),('S','0094561','2 x .5 GL',None),('S','4783481','6 x .5 GL',None)],
 '1013': [('B','735025','4 x 5 LB',None),('B','196010','4 x 5 LB',None),('G','164216','4 x 5 LB',None),('G','392312','4 x 5 LB',None),('S','3311501','4 x 5 LB',None)],
 '1015': [('B','196004','6 x 24 OZ',None),('B','196025','6 x 2.5 LB',None),('S','4470791','4 x 2.5 LB',None)],
 '1019': [('G','212779','2 x 4 LB',None),('S','0033107','2 x 4 LB',None)],
 '1027': [('B','137559','6 x 8 OZ',None)],
 '1037': [('B','191382','240 x 2.4 OZ','240 x 1 EA'),('G','431739','240 x 2.4 OZ','240 x 1 EA'),('S','5068151','240 x 2.4 OZ','240 x 1 EA')],
 '1044': [('B','119164','1 x 25 LB',None),('G','227528','2 x 25 LB',None),('S','3712371','1 x 50 LB',None),('S','3713691','1 x 25 LB',None)],
 '1047': [('B','191383','4 x 5 LB',None),('B','195310','4 x 5 LB',None),('G','768661','4 x 5 LB',None),('S','2382581','4 x 5 LB',None)],
 '1052': [('B','191258','2 x 2.5 GAL',None),('G','441631','2 x 2.5 GA',None),('S','5068241','2 x 2.5 GL',None)],
 '1062': [('B','138201','1 x 24 CT',None),('B','106006','1 x 24 CT',None),('G','198633','24 x 1 EA',None),('S','1908481','1 x 24 PK','24 x 1 EA')],
 '1076': [('B','140003','1 x 10 LB',None),('B','209306','1 x 10 LB',None),('G','198684','1 x 10 LB',None),('S','1907601','1 x 10 LB',None)],
 '1080': [('B','155012','1 x 50 LB',None),('B','206340','1 x 50 LB',None),('S','4708531','1 x 50 LB',None)],
 '1089': [('B','110417','6 x #10 CAN',None),('G','489220','4 x 1 GA',None),('S','2097871','6 x 10 CN',None)],
 '1093': [('B','209304','1 x 50 LB',None),('B','191771','1 x 50 LB',None),('G','436994','1 x 50 LB',None),('S','5068981','1 x 50 LB',None)],
 '1095': [('B','674107','200 x 9 GRM','200 x 1 EA'),('G','187216','200 x 9 GR','200 x 1 EA')],
 '1104': [('B','206295','1 x 15 LB',None),('G','543178','1 x 15 LB',None),('G','525897','1 x 15 LB',None),('S','0022310','1 x 15 LB',None)],
 '1113': [('B','780002','1 x 25 LB',None),('B','780046','1 x 25 LB',None),('G','563191','1 x 50 LB',None),('S','1735361','1 x 25 LB',None)],
 '1118': [('B','787020','1 x 5 GAL',None),('G','175331','1 x 2.5 GA',None),('G','325384','1 x 5 GA',None),('S','1959751','1 x 5 GL',None)],
 '1122': [('B','903579','1 x 2.5 GAL',None),('G','740382','1 x 2.5 GA',None),('G','732880','1 x 5 GA',None),('S','2544801','1 x 2.5 GL',None)],
 '1129': [('B','121238','4 x 1 LTR',None),('G','639144','4 x 1 LT',None),('S','4937181','4 x 1 LT',None)],
 '1135': [('B','210033','1 x 20 LB',None),('S','4865241','1 x 50 PK','50 x 1 EA')],
 '1143': [('B','178002','32 x 16.9 OZ','32 x 1 EA'),('B','630142','24 x 16.9 OZ','24 x 1 EA')],
 '1145': [('B','194225','2 x 5 LB',None)],
 '1149': [('G','266519','12 x 60 1N','720 x 1 EA'),('S','0003125','12 x 50 PK','600 x 1 EA')],
}
# Existing accepted identities whose packs explicitly count individual portions.
# No universal "outer pack count = pieces" rule: a 4x5lb bag is not 4 servings.
COUNTED = {'1001':72, '1038':213, '1075':None, '1087':48, '1132':32, '1140':30}
REASONS = {
 '1010':'Individually wrapped gluten-free hamburger buns, 24 x 3.2 oz.',
 '1011':'Cultured low-fat 1% buttermilk; excludes whole and 1.5% variants.',
 '1013':'Yellow American cheese, 120 slices per 5 lb; brands may differ.',
 '1015':'Sliced pepper jack, nominal 0.75 oz; excludes the 0.73 oz listing.',
 '1019':'Milk chocolate flakes, frozen topping, priced by weight.',
 '1027':'Instant classic-roast coffee, not liquid coffee concentrate.',
 '1037':'Turano 97615 potato dough balls, 240 pieces at 2.4 oz; excludes baked buns.',
 '1044':'Hotel-and-restaurant all-purpose flour; excludes cake flour.',
 '1047':'All-beef skinless 7-inch 5-to-1-pound franks; excludes other sizes.',
 '1052':'Saputo 1011848 vanilla soft-serve mix; no weight/volume density assumed.',
 '1062':'Whole premium iceberg lettuce, 24 heads; excludes chopped lettuce.',
 '1076':'Fresh whole medium white mushrooms; excludes sliced and canned.',
 '1080':'Whole yellow jumbo onions; excludes red onions and prepared onions.',
 '1089':'Sliced jalapenos; no drained-weight or gallon-to-weight assumption.',
 '1093':'Fresh whole russet/chipping potatoes used as an ingredient-equivalence estimate; brand/grade suitability awaits Operations.',
 '1095':'Single-serving sweet relish packets, 200 x 9 g; excludes bulk relish.',
 '1104':'Burger-and-fry seasoning in 15 lb cases; excludes sweet-potato seasoning.',
 '1113':'Extra-fine granulated cane sugar; excludes explicit beet sugar and packets.',
 '1118':'Cherry Coca-Cola fountain syrup BIB, not ready-to-drink soda.',
 '1122':'Coke Zero Sugar syrup BIB; explicit 5.25:1 listing held separately.',
 '1129':'Monin green mint syrup M-FR021F.',
 '1135':'Fresh 5x5 two-layer tomatoes; excludes 4x5, 5x6 and Roma. Only the 50-count case supplies an each price.',
 '1143':'Purified water in 16.9 oz bottles; excludes spring water and bulk containers.',
 '1145':'Cooked chicken breast fillet with grill marks; excludes breaded chicken.',
 '1149':'Clear 20 oz cold-drink cups; source sleeve counts explicitly multiplied.',
}

def supplier(dc):
 for code, value in SUPPLIERS.items():
  if dc.startswith({'B':'BEN E. KEITH','G':'GORDON FOOD SERVICE','S':'SHAMROCK'}[code]): return value
 return 'Sysco' if dc.startswith('SYSCO') else None

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def build(catalog, source=ROOT/SOURCE):
 if sha(source) != SOURCE_SHA: raise ValueError('2025 purchase file changed; re-review required')
 with source.open(encoding='utf-8-sig') as f:
  for _ in range(7): next(f)
  rows=[dict(r,sourceRow=n+9) for n,r in enumerate(csv.DictReader(f)) if r.get('CONCEPT')=='MOOYAH']
 ingredients={r['source_id']:r for r in catalog}
 specs=[(i,SUPPLIERS[s],sku,pack,cost,True) for i,rs in RULES.items() for s,sku,pack,cost in rs]
 for i,count in COUNTED.items():
  for p in ingredients[i]['products']:
   if not any(supplier(r['Dc Name'])==p['supplier'] and r['DCPN']==p['sku'] for r in rows): continue
   if p['pack'] is None: continue
   qty=int(p['pack'].split('x')[0].strip()) if count is None else count
   specs.append((i,p['supplier'],p['sku'],p['pack'],f'{qty} x 1 EA',False))
 links=[]; audit=[]
 script=Path(__file__).resolve().relative_to(ROOT)
 for i,sup,sku,pack,cost,equivalent in specs:
  matches=[r for r in rows if supplier(r['Dc Name'])==sup and r['DCPN']==sku and f"{r['DC Product Pck Qty']} x {r['DC Product Pck Sz']}"==pack]
  if not matches: raise ValueError(f'No reviewed source pack: {i} {sup} {sku} {pack}')
  if any(not r['Transaction Day'].startswith('2025-') for r in matches): raise ValueError('Non-2025 observation')
  existing=next((p for p in ingredients[i]['products'] if p['supplier']==sup and p['sku']==sku),None)
  if existing and existing['pack'] != pack: raise ValueError('Existing product metadata differs')
  reason=REASONS.get(i,'Existing accepted product; individual pieces explicitly counted in the source pack.')
  refs=[f'{SOURCE}:CSV:{r["sourceRow"]}' for r in [matches[0],matches[-1]]]
  entry={
   'ingredientSourceId':i,'supplier':sup,'sku':sku,
   'name':existing['name'] if existing else matches[-1]['DC Prod Desc'],
   'pack':pack,'mappingStatus':existing['status'] if existing else 'accepted',
   'sourceRefs':sorted(set(refs+[f'{script}#ingredient-{i}'])),
   'scope':reason,'operationsApproval':'Pending','acceptedAt':'2026-10-23',
   'storeIds':sorted({r['Store'] for r in matches})}
  if equivalent: entry['matchKind']='ingredient_equivalent'
  if cost:
   entry['costingPack']=cost
   entry['conversionReason']=f'Source {pack} describes individual units: {cost}. No yield or density assumption.'
  links.append(entry)
  audit.append(dict(ingredientId=i,ingredient=ingredients[i]['name'],supplier=sup,sku=sku,sourcePack=pack,costingPack=cost,reason=reason,rows=len(matches),stores=len(entry['storeIds']),descriptions=sorted({r['Product Desc']+' / '+r['DC Prod Desc'] for r in matches})))
 return links,audit

def main():
 parser=argparse.ArgumentParser();parser.add_argument('--catalog-snapshot',type=Path,required=True);parser.add_argument('--output-dir',type=Path,required=True);args=parser.parse_args()
 catalog=json.loads(args.catalog_snapshot.read_text());links,audit=build(catalog)
 files=[SOURCE,Path(__file__).resolve().relative_to(ROOT),args.catalog_snapshot.resolve().relative_to(ROOT)]
 artifact={'brandKey':'mooyah','sourceFiles':[{'filename':str(p),'sha256':sha(ROOT/p)} for p in files],'links':links}
 args.output_dir.mkdir(parents=True,exist_ok=True)
 (args.output_dir/'recipe_catalog_product_links.json').write_text(json.dumps(artifact,indent=2)+'\n')
 (args.output_dir/'reviewed_links.json').write_text(json.dumps(audit,indent=2)+'\n')
 print(json.dumps({'links':len(links),'ingredients':len({r['ingredientSourceId'] for r in links}),'newEquivalents':sum(r.get('matchKind')=='ingredient_equivalent' for r in links),'conversions':sum('costingPack' in r for r in links)}))

if __name__=='__main__':main()
