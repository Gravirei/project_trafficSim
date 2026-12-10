# Reference only: how prototypes/console/network-data.js links/stubs were derived (2026-12-09).
# Inputs: /tmp/junctions.json (junction_def export) and /tmp/osm.xml (OSM API map dump of the area).
# Port this logic to TypeScript in backend/src/scripts/seedJunctions.ts (see console-implementation-prompt.md, Part A step 5).
import json, math, xml.etree.ElementTree as ET
from collections import defaultdict
J = json.load(open('/tmp/junctions.json'))
jid = {int(j['id'][3:]): j for j in J}
root = ET.parse('/tmp/osm.xml').getroot()
nodes = {int(n.get('id')): (float(n.get('lat')), float(n.get('lon'))) for n in root.iter('node')}
ROAD = {'primary','secondary','tertiary','trunk','primary_link','secondary_link','trunk_link'}
adj = defaultdict(set); name = {}
for w in root.iter('way'):
    tags = {t.get('k'): t.get('v') for t in w.iter('tag')}
    if tags.get('highway') not in ROAD: continue
    nds = [int(nd.get('ref')) for nd in w.iter('nd')]
    for a, b in zip(nds, nds[1:]):
        adj[a].add(b); adj[b].add(a); name[(a,b)] = name[(b,a)] = tags.get('name', '')
def dist(a, b):
    dy = (a[0]-b[0])*111320; dx = (a[1]-b[1])*111320*math.cos(math.radians(a[0])); return math.hypot(dx, dy)
def bearing(a, b):
    dy = (b[0]-a[0]); dx = (b[1]-a[1])*math.cos(math.radians(a[0])); return (math.degrees(math.atan2(dx, dy)) + 360) % 360
def adiff(x, y): d = abs(x-y) % 360; return min(d, 360-d)
def leg_of(j, br): return min(range(len(j['angles'])), key=lambda i: adiff(j['angles'][i], br))
MAXLEN, STUB, MAXTURN = 900, 170, 55
links, stubs, seen = [], [], set()
for nid, j in jid.items():
    for first in adj[nid]:
        path = [nid, first]; length = dist(nodes[nid], nodes[first]); end = None
        while True:
            cur = path[-1]
            if cur in jid and cur != nid: end = cur; break
            if length > MAXLEN: break
            prev = path[-2]; hb = bearing(nodes[prev], nodes[cur])
            cands = [n for n in adj[cur] if n != prev and n not in path]
            if not cands: break
            nxt = min(cands, key=lambda n: adiff(bearing(nodes[cur], nodes[n]), hb))
            if adiff(bearing(nodes[cur], nodes[nxt]), hb) > MAXTURN: break
            length += dist(nodes[cur], nodes[nxt]); path.append(nxt)
        pts = [nodes[n] for n in path]
        la = leg_of(j, bearing(pts[0], pts[min(2, len(pts)-1)]))
        road = name.get((path[0], path[1]), '')
        if end is not None:
            key = (min(nid, end), max(nid, end), round(bearing(nodes[min(nid,end)], nodes[max(nid,end)]))//1)
            # keep both carriageways but not the same walk found from both ends
            sig = tuple(sorted(path[1:-1]))[:6]
            if (min(nid,end), max(nid,end), sig) in seen: continue
            seen.add((min(nid,end), max(nid,end), sig))
            jb = jid[end]
            links.append({'a': j['code'], 'b': jb['code'], 'la': la, 'lb': leg_of(jb, bearing(pts[-1], pts[-3] if len(pts) > 2 else pts[-2])),
                          'm': round(length), 'road': road, 'pts': [[round(p[1], 6), round(p[0], 6)] for p in pts]})
        else:
            cut, L = [pts[0]], 0
            for p in pts[1:]:
                L += dist(cut[-1], p); cut.append(p)
                if L > STUB: break
            if L > 30: stubs.append({'a': j['code'], 'la': la, 'road': road, 'pts': [[round(p[1], 6), round(p[0], 6)] for p in cut]})
pairs = {tuple(sorted((l['a'], l['b']))) for l in links}
print('links', len(links), 'unique pairs', len(pairs), 'stubs', len(stubs))
deg = defaultdict(int)
for a, b in pairs: deg[a] += 1; deg[b] += 1
print('junction degree:', sorted(deg.items()))
print('isolated:', [j['code'] for j in J if j['code'] not in deg])
json.dump({'junctions': [{'code': j['code'], 'name': j['name'], 'shape': j['shape'], 'legs': j['legs'], 'angles': j['angles'], 'legNames': j['legNames'], 'lat': j['lat'], 'lng': j['lng']} for j in J], 'links': links, 'stubs': stubs},
          open('/tmp/network.json', 'w'), ensure_ascii=False, separators=(',', ':'))
import os; print(os.path.getsize('/tmp/network.json'), 'bytes')
