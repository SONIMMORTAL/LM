"""Per-object medians (pct vs the no-reflection target) per tier, and the named regions, from numbers.json."""
import json, statistics as st, sys
from collections import defaultdict
V = sys.argv[1]
tiers = sys.argv[2].split(",") if len(sys.argv) > 2 else ["high"]
n = json.load(open(V + "/numbers.json"))
out = {"objects": {}, "regions": {}}
for t in tiers:
    agg = defaultdict(list)
    for pose, R in n.items():
        for obj, row in R["objects"].items():
            v = row["pct_vs_norefl"].get(t)
            if v is not None and row["cycles-norefl"]["lin_luma"] > 0.002:
                agg[obj].append(v)
    out["objects"][t] = {o: {"median": round(st.median(v), 1), "min": round(min(v), 1), "max": round(max(v), 1), "poses": len(v)} for o, v in agg.items()}
    out["regions"][t] = {f"{p}: {rn}": row["pct_vs_norefl"].get(t) for p, R in n.items() for rn, row in R["regions"].items()}
json.dump(out, open(V + "/summary.json", "w"), indent=1)
for t in tiers:
    o = out["objects"][t]
    print(f"== {t}: objects within 3%: {sum(abs(v['median']) <= 3 for v in o.values())}/{len(o)}, within 5%: {sum(abs(v['median']) <= 5 for v in o.values())}/{len(o)}")
    for k in sorted(o, key=lambda k: -abs(o[k]["median"]))[:12]:
        print(f"   {k:45s} {o[k]['median']:+6.1f} ({o[k]['min']:+.1f}..{o[k]['max']:+.1f}, {o[k]['poses']} poses)")
