"""Build SQL for the places table from HIRA's 전국 병의원 및 약국 현황 (opendata.hira.or.kr, sno=11925).

Usage: python -P tools/hira_import.py <folder with the unzipped .xlsx files> <out.sql> <version e.g. 2026.9>
Hospitals: institutions (상급종합·종합·병원·의원·보건소·보건지소·보건의료원) that list 소아청소년과.
Pharmacies: all. Licence: 공공누리 제1유형 (출처표시) — the app shows the source under the list.
"""
import os, sys, re, time, openpyxl

src, out, ver = sys.argv[1], sys.argv[2], sys.argv[3]
fs = {f.split('.')[0]: os.path.join(src, f) for f in os.listdir(src) if f.endswith('.xlsx')}
rows = lambda k: openpyxl.load_workbook(fs[k], read_only=True).worksheets[0].iter_rows(min_row=2, values_only=True)
TYPES = {'01', '11', '21', '31', '71', '72', '75'}
# clinics that list 소아청소년과 on paper but whose name says another specialty: not where a parent takes a sick baby
OTHER = re.compile(r'성형|피부|안과|비뇨|정형|신경외과|신경과|정신|마취|통증|영상의학|재활|탈모|비만|미용|항문|척추|관절|흉부|산부인과|여성의원|치과|한의')
DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

ped = {}
for r in rows('5'):
    if r[2] == '11':
        ped[r[0]] = int(r[4] or 0)
codes = {}
for r in rows('10'):
    codes.setdefault(r[0], set()).add(r[2])
det = {r[0]: r for r in rows('4')}

def hhmm(v):
    d = re.sub(r'\D', '', str(v or ''))
    if not d or int(d) == 0:
        return None
    d = d.zfill(4)[-4:]
    h, m = int(d[:2]), int(d[2:])
    return d if h <= 24 and m < 60 else None

def hours(r):
    if not r:
        return None, False
    o = {}
    for i, k in enumerate(DAYS):
        a, b = hhmm(r[20 + 2 * i]), hhmm(r[21 + 2 * i])
        o[k] = [a, b] if a and b and b > a else None
    if not any(o.values()):
        return None, False
    late = any(o[k] and o[k][1] >= '2100' for k in DAYS[1:6]) or bool(o['sun'])
    return o, late

def q(v):
    return 'NULL' if v is None or v == '' or v == 'None' else "'" + str(v).replace("'", "''").strip() + "'"

now = int(time.time() * 1000)
vals = []
nh = npd = nn = 0
import json
for r in rows('1'):
    i, name, typ = r[0], r[1], r[2]
    if typ not in TYPES or i not in ped or not r[28] or not r[29]:
        continue
    c = codes.get(i, set())
    hrs, late = hours(det.get(i))
    d = det.get(i)
    park = 1 if d and str(d[5] or '0').strip() not in ('0', '', 'None') else 0
    pedi = 1 if ped[i] > 0 or '소아' in (name or '') or 'S8' in c else 0
    if not pedi and typ == '31' and OTHER.search(name or ''):
        continue
    moon = 1 if 'S8' in c else 0
    night = 1 if moon or '03' in c or late else 0
    vals.append(f"({q(i)},'hospital',{q(name)},{q(r[10])},{q(r[11])},{float(r[29])},{float(r[28])},{pedi},{moon},{night},0,{q(json.dumps(hrs, ensure_ascii=False) if hrs else None)},{park},'hira',{now})")
    nh += 1; npd += pedi; nn += night
np_ = 0
for r in rows('2'):
    if not r[13] or not r[14]:
        continue
    vals.append(f"({q(r[0])},'pharmacy',{q(r[1])},{q(r[10])},{q(r[11])},{float(r[14])},{float(r[13])},0,0,0,0,NULL,0,'hira',{now})")
    np_ += 1

head = "INSERT INTO places (id, kind, name, addr, tel, lat, lng, is_pediatric, is_moonlight, is_night, checkup, hours, parking, source, updated_at) VALUES\n"
tail = ("\nON CONFLICT(id) DO UPDATE SET kind=excluded.kind, name=excluded.name, addr=excluded.addr, tel=excluded.tel, lat=excluded.lat, lng=excluded.lng,"
        " is_pediatric=excluded.is_pediatric, is_moonlight=excluded.is_moonlight, is_night=excluded.is_night, hours=excluded.hours, parking=excluded.parking,"
        " source=excluded.source, updated_at=excluded.updated_at;\n")
with open(out, 'w', encoding='utf-8') as f:
    f.write("DELETE FROM places WHERE source = 'hira';\n")  # a full refresh: places that closed or were filtered out go away
    for k in range(0, len(vals), 150):
        f.write(head + ',\n'.join(vals[k:k + 150]) + tail)
    f.write(f"INSERT INTO kv (key, value, updated_at) VALUES ('places:hira_file', {q(ver)}, {now}) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;\n")
print(f'hospitals {nh} (pediatric specialist {npd}, night/holiday {nn}), pharmacies {np_}, statements {len(vals)//150+2}')
