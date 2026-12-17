import json,difflib,re,sys
f=json.load(open('data/feedback.json')); v=f if isinstance(f,list) else (f.get('items') or list(f.values()))
keys=sys.argv[1].split(',')
def sents(t): return [s.strip() for s in re.split(r'(?<=[.!?])\s+|\n',t) if s.strip()]
for x in v:
  if x['key'] not in keys: continue
  a,b=sents(x['draft']),sents(x['mine']['text'])
  print(f"\n######## {x['key']} {x['edit']} {x['similarity']} type={x['analysis']['type']} draft={len(x['draft'])} mine={len(x['mine']['text'])}")
  for l in difflib.unified_diff(a,b,lineterm='',n=0):
    if l.startswith(('---','+++','@@')): continue
    print(l[:260])
