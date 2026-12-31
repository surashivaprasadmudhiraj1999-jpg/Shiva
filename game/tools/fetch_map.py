#!/usr/bin/env python3
"""Download the Greater Hyderabad extract from Overture Maps (public S3 bucket).  python fetch_map.py RAW_DIR
needs: pip install pyarrow shapely numpy"""
import os,sys,time,json,urllib.request
import pyarrow as pa, pyarrow.fs as fs, pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.parquet as pq
S=sys.argv[1]
B=(78.18,17.17,78.72,17.66); REL='2026-12-16.0'
os.makedirs(S,exist_ok=True); kw={}
p=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy')
if p: kw['proxy_options']=p
f=fs.S3FileSystem(anonymous=True,region='us-west-2',tls_ca_file_path=os.environ.get('SSL_CERT_FILE'),request_timeout=120,connect_timeout=30,**kw)
def get(theme,typ,cols):
    out=f'{S}/{typ}.parquet'
    if os.path.exists(out): return
    t=time.time()
    d=ds.dataset(f'overturemaps-us-west-2/release/{REL}/theme={theme}/type={typ}/',filesystem=f,format='parquet')
    if cols is None: print(d.schema); cols=d.schema.names
    b=pc.field('bbox')
    flt=(pc.field('bbox','xmin')<B[2])&(pc.field('bbox','xmax')>B[0])&(pc.field('bbox','ymin')<B[3])&(pc.field('bbox','ymax')>B[1])
    tb=d.to_table(columns=[c for c in cols if c in d.schema.names],filter=flt)
    pq.write_table(tb,out); print(typ,tb.num_rows,round(time.time()-t),'s',os.path.getsize(out)//1024,'KB',flush=True)
for a in [('divisions','division',['id','geometry','names','subtype','class','population']),
 ('base','water',['id','geometry','names','subtype','class']),
 ('base','land_use',['id','geometry','names','subtype','class']),
 ('base','infrastructure',['id','geometry','names','subtype','class']),
 ('transportation','segment',['id','geometry','names','subtype','class','subclass','connectors','road_flags','rail_flags','level_rules','access_restrictions','width_rules']),
 ('places','place',['id','geometry','names','categories','basic_category','taxonomy','confidence','operating_status']),
 ('buildings','building',['id','geometry','names','height','num_floors','subtype','class','sources'])]:
    get(*a)
