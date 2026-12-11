// 亲属关系地图 — 纯几何 / 区域校验引擎（不依赖 DOM）
// 供 Vue 工作区与 node 测试共用：几何工具、区域合规校验。
var KinGeo = (function () {
    function cross(o, a, b) {
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    }

    function convexHull(pts) {
        var p = pts.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
        if (p.length < 3) return p;
        var lower = [], i;
        for (i = 0; i < p.length; i++) {
            while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p[i]) <= 0) lower.pop();
            lower.push(p[i]);
        }
        var upper = [];
        for (i = p.length - 1; i >= 0; i--) {
            while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p[i]) <= 0) upper.pop();
            upper.push(p[i]);
        }
        lower.pop();
        upper.pop();
        return lower.concat(upper);
    }

    function padPolygon(poly, factor, minDeg) {
        if (!poly.length) return poly;
        var clat = 0, clng = 0;
        poly.forEach(function (v) { clat += v[0]; clng += v[1]; });
        clat /= poly.length;
        clng /= poly.length;
        return poly.map(function (v) {
            var lat = clat + (v[0] - clat) * factor;
            var lng = clng + (v[1] - clng) * factor;
            var dlat = lat - clat, dlng = lng - clng;
            var dist = Math.sqrt(dlat * dlat + dlng * dlng);
            if (dist < minDeg && dist > 1e-12) {
                var k = minDeg / dist;
                lat = clat + dlat * k;
                lng = clng + dlng * k;
            }
            return [lat, lng];
        });
    }

    function pointInPolygon(pt, poly) {
        if (!poly || poly.length < 3) return false;
        var x = pt[0], y = pt[1];
        var inside = false;
        for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            var xi = poly[i][0], yi = poly[i][1];
            var xj = poly[j][0], yj = poly[j][1];
            var intersect = ((yi > y) !== (yj > y)) &&
                (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    }

    function polyCenter(poly) {
        var la = 0, ln = 0;
        poly.forEach(function (v) { la += v[0]; ln += v[1]; });
        return [la / poly.length, ln / poly.length];
    }

    function boxAround(pts, pad) {
        var minLa = 90, maxLa = -90, minLn = 180, maxLn = -180;
        pts.forEach(function (p) {
            minLa = Math.min(minLa, p[0]); maxLa = Math.max(maxLa, p[0]);
            minLn = Math.min(minLn, p[1]); maxLn = Math.max(maxLn, p[1]);
        });
        return [
            [minLa - pad, minLn - pad],
            [minLa - pad, maxLn + pad],
            [maxLa + pad, maxLn + pad],
            [maxLa + pad, minLn - pad]
        ];
    }

    function newRegionId() {
        return 'r_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

    // 两线段是否真交叉（严格相交，端点接触不算）
    function segCross(p1, p2, p3, p4) {
        function d(a, b, c) {
            return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        }
        var d1 = d(p3, p4, p1), d2 = d(p3, p4, p2);
        var d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
        function opp(x, y) { return (x > 0 && y < 0) || (x < 0 && y > 0); }
        return opp(d1, d2) && opp(d3, d4);
    }

    // 多边形是否自相交（"8 字形"这类边穿过边）。返回交叉描述或 null。
    function selfIntersectReason(poly) {
        var n = poly.length;
        if (n < 4) return null;
        for (var i = 0; i < n; i++) {
            for (var j = i + 2; j < n; j++) {
                if (i === 0 && j === n - 1) continue;
                if (segCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) {
                    return '边框自相交（第 ' + (i + 1) + ' 与第 ' + (j + 1) + ' 条边交叉）';
                }
            }
        }
        return null;
    }

    // 顶点跨度的最大维度（km）：纬度 1°≈111km，经度乘以 cos(纬度) 修正。
    function spanKmOf(poly, libArg) {
        var lib = libArg || (typeof L !== 'undefined' ? L : null);
        var b = lib.latLngBounds(poly);
        var kmLat = Math.abs(b.getNorth() - b.getSouth()) * 111;
        var kmLng = Math.abs(b.getEast() - b.getWest()) * 111 * Math.cos((b.getNorth() + b.getSouth()) / 2 * Math.PI / 180);
        return Math.max(kmLat, kmLng);
    }

    // 多边形面积（km²，鞋带公式，按平均纬度做等距近似）
    function polyAreaKm2(poly) {
        if (!poly || poly.length < 3) return 0;
        var clat = 0;
        poly.forEach(function (v) { clat += v[0]; });
        clat /= poly.length;
        var rad = Math.PI / 180, R = 6371;
        var pts = poly.map(function (v) {
            return [v[1] * rad * R * Math.cos(clat * rad), v[0] * rad * R];
        });
        var s = 0;
        for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            s += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
        }
        return Math.abs(s / 2);
    }

    // 区域合规校验：返回 null 表示合规，否则返回不合规原因
    function regionInvalidReason(poly, cfg, libArg) {
        cfg = cfg || (typeof window !== 'undefined' ? window.CONFIG : CONFIG);
        if (!poly || poly.length < 3) return '至少需要 3 个顶点';
        var selfX = selfIntersectReason(poly);
        if (selfX) return selfX + '，请把交叉处的顶点删掉重画';
        var km = spanKmOf(poly, libArg);
        if (km < cfg.REGION_MIN_SPAN_KM) return '范围过小（顶点几乎重合）';
        if (polyAreaKm2(poly) < cfg.REGION_MIN_AREA_KM2) {
            return '顶点几乎在一条线上，没有围出面积（跨度约 ' + Math.round(km) + ' km）';
        }
        if (km > cfg.REGION_MAX_SPAN_KM) return '跨度约 ' + Math.round(km) + ' km，超过上限 ' + cfg.REGION_MAX_SPAN_KM + ' km';
        return null;
    }

    return {
        cross: cross,
        convexHull: convexHull,
        padPolygon: padPolygon,
        pointInPolygon: pointInPolygon,
        polyCenter: polyCenter,
        boxAround: boxAround,
        newRegionId: newRegionId,
        segCross: segCross,
        selfIntersectReason: selfIntersectReason,
        spanKmOf: spanKmOf,
        polyAreaKm2: polyAreaKm2,
        regionInvalidReason: regionInvalidReason
    };
})();

if (typeof window !== 'undefined') window.KinGeo = KinGeo;
if (typeof module !== 'undefined' && module.exports) module.exports = KinGeo;