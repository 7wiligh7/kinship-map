// 亲属关系地图 — 地名搜索引擎（经典脚本，供 Vue 工作区使用）
// 依赖全局：CONFIG、Geocode（geocode.js）、showDialog / toast / esc（由 Vue 注入）。
var state = { _placeResults: null, _slowOk: false, _geoFails: {} };

var GEO_PROBE_KEY = 'kinmap_geo_probe';
var GEO_PROBE_TTL = 24 * 60 * 60 * 1000;
var GEO_DEAD_KEY = 'kinmap_geo_dead';
var GEO_DEAD_TTL = 20 * 60 * 1000;
var GEO_KEY_LS = { amap: 'kinmap_amap_key', tianditu: 'kinmap_tdt_key' };

var AMAP_ERR_TEXT = {
    INVALID_USER_KEY: 'key 无效（REST 接口需「Web服务」类型 key）',
    USERKEY_PLAT_NOMATCH: 'key 服务类型不对（需「Web服务」）',
    USER_DAILY_QUERY_OVER_LIMIT: 'key 今日配额已用完',
    DAILY_QUERY_OVER_LIMIT: 'key 今日配额已用完',
    NOT_SUPPORT_HTTPS: '该 key 不支持 https 调用'
};

var PHOTON_KIND = {
    village: '村', hamlet: '自然村', town: '镇', city: '市', county: '县',
    district: '区', municipality: '直辖市', state: '省', country: '国家',
    house: '门牌', street: '道路', locality: '地名', farm: '农场'
};

var GEO_PROVIDERS = {
    esri:      { src: 'Esri',  fn: geocodeEsri, slow: true },
    nominatim: { src: 'OSM',   fn: geocodeNominatim, slow: true },
    photon:    { src: 'Photon', fn: geocodePhoton, slow: true },
    amap:      { src: '高德',   fn: geocodeAmap, keyStore: 'amap' },
    tianditu:  { src: '天地图', fn: geocodeTianditu, keyStore: 'tianditu' }
};

function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fetchJson(url, ms) {
    ms = ms || CONFIG.GEOCODE.TIMEOUT || 10000;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, ms) : null;
    var done = function () { if (timer) clearTimeout(timer); };
    return fetch(url, ctrl ? { signal: ctrl.signal } : undefined).then(function (res) {
        done();
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
    }, function (e) {
        done();
        throw markFetchError(e);
    });
}

function markFetchError(e) {
    if (e && e.name === 'AbortError') {
        var t = new Error('请求超时');
        t.timeout = true;
        return t;
    }
    if (e instanceof TypeError) {
        var n = new Error('网络不可达');
        n.network = true;
        return n;
    }
    return e;
}

function geocodeEsri(q, tmo) {
    var c = map ? map.getCenter() : L.latLng(CONFIG.CENTER[0], CONFIG.CENTER[1]);
    var url = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates' +
        '?f=json&singleLine=' + encodeURIComponent(q) +
        '&maxLocations=' + (CONFIG.GEOCODE.LIMIT || 6) +
        '&outFields=LongLabel,Match_addr&outSR=4326' +
        '&langCode=' + encodeURIComponent(CONFIG.GEOCODE.LANGUAGE || 'zh-CN') +
        '&location=' + c.lng.toFixed(5) + ',' + c.lat.toFixed(5);
    return fetchJson(url, tmo).then(function (j) {
        return (j.candidates || []).filter(function (cd) {
            return cd.extent || cd.location;
        }).map(function (cd) {
            var e = cd.extent;
            var attrs = cd.attributes || {};
            return {
                name: attrs.Match_addr || cd.address || q,
                address: attrs.LongLabel || cd.address || '',
                bbox: e ? { south: e.ymin, west: e.xmin, north: e.ymax, east: e.xmax } : null,
                lat: cd.location ? cd.location.y : null,
                lng: cd.location ? cd.location.x : null
            };
        });
    });
}

function geocodeNominatim(q, tmo) {
    var url = 'https://nominatim.openstreetmap.org/search?format=jsonv2' +
        '&limit=' + (CONFIG.GEOCODE.LIMIT || 6) +
        '&accept-language=' + encodeURIComponent(CONFIG.GEOCODE.LANGUAGE || 'zh-CN') +
        (CONFIG.GEOCODE.EMAIL ? '&email=' + encodeURIComponent(CONFIG.GEOCODE.EMAIL) : '') +
        '&q=' + encodeURIComponent(q);
    return fetchJson(url, tmo).then(function (arr) {
        return (arr || []).map(function (it) {
            var bb = it.boundingbox;
            var parts = String(it.display_name || '').split(',');
            return {
                name: parts[0] || q,
                address: it.display_name || it.type || '',
                bbox: bb ? { south: +bb[0], north: +bb[1], west: +bb[2], east: +bb[3] } : null,
                lat: +it.lat,
                lng: +it.lon
            };
        }).filter(function (r) {
            return r.bbox || (typeof r.lat === 'number' && typeof r.lng === 'number');
        });
    });
}

function amapError(j) {
    var info = j && j.info ? String(j.info) : '接口异常';
    // 不带「高德：」前缀：调用处（errs.push / 测试行）已拼接来源名
    return new Error(AMAP_ERR_TEXT[info] || info);
}

function geocodeAmap(q, tmo) {
    var key = geoKey('amap');
    if (!key) return Promise.reject(new Error('未配置高德 key'));
    var url = 'https://restapi.amap.com/v3/place/text?key=' + encodeURIComponent(key) +
        '&keywords=' + encodeURIComponent(q) +
        '&offset=' + (CONFIG.GEOCODE.LIMIT || 6) + '&page=1&extensions=base';
    return fetchJson(url, tmo).then(function (j) {
        if (String(j.status) !== '1') throw amapError(j);
        var list = (j.pois || []).map(function (p) {
            var loc = String(p.location || '').split(',');
            if (loc.length !== 2 || !loc[0]) return null;
            var wgs = Geocode.gcj02ToWgs84(parseFloat(loc[0]), parseFloat(loc[1]));
            return {
                name: p.name || q,
                address: (p.pname || '') + (p.cityname || '') + (p.adname || '') + (p.address || ''),
                bbox: null,
                lat: wgs[1],
                lng: wgs[0]
            };
        }).filter(Boolean);
        if (list.length) return list;
        // POI 没搜到（部分自然村/组未收录）→ 退回行政区划地理编码，至少定位到所属市县镇
        return geocodeAmapDistrict(q, key);
    });
}

function geocodeAmapDistrict(q, key) {
    var url = 'https://restapi.amap.com/v3/geocode/geo?key=' + encodeURIComponent(key) +
        '&address=' + encodeURIComponent(q) + '&multiResult=true';
    return fetchJson(url).then(function (j) {
        if (String(j.status) !== '1') return [];
        return (j.geocodes || []).map(function (g) {
            var loc = String(g.location || '').split(',');
            if (loc.length !== 2 || !loc[0]) return null;
            var wgs = Geocode.gcj02ToWgs84(parseFloat(loc[0]), parseFloat(loc[1]));
            return {
                name: g.district || q,
                address: (g.formatted_address || '') + (g.level ? '（' + g.level + '）' : ''),
                bbox: null,
                lat: wgs[1],
                lng: wgs[0]
            };
        }).filter(Boolean);
    });
}

function geocodePhoton(q, tmo) {
    var c = map ? map.getCenter() : L.latLng(CONFIG.CENTER[0], CONFIG.CENTER[1]);
    var url = 'https://photon.komoot.io/api?q=' + encodeURIComponent(q) +
        '&limit=' + (CONFIG.GEOCODE.LIMIT || 6) +
        '&lat=' + c.lat.toFixed(4) + '&lon=' + c.lng.toFixed(4);
    return fetchJson(url, tmo).then(function (j) {
        return (j.features || []).map(function (f) {
            var p = f.properties || {};
            var g = f.geometry && f.geometry.coordinates;
            if (!g || g.length !== 2 || typeof g[0] !== 'number') return null;
            var parts = [p.country, p.state, p.city, p.county, p.district];
            var seen = {}, addr = [];
            parts.forEach(function (x) {
                if (!x || seen[x] || x === p.name) return; // 去重、避免与名称重复
                seen[x] = true;
                addr.push(x);
            });
            var kind = PHOTON_KIND[p.osm_value] || p.osm_value || '';
            return {
                name: p.name || q,
                address: addr.join(' ') + (kind ? '（' + kind + '）' : ''),
                bbox: p.extent ? { west: p.extent[0], north: p.extent[1], east: p.extent[2], south: p.extent[3] } : null,
                lat: g[1],
                lng: g[0]
            };
        }).filter(Boolean);
    });
}

function geocodeTianditu(q, tmo) {
    var key = geoKey('tianditu');
    if (!key) return Promise.reject(new Error('未配置天地图 tk'));
    var ds = JSON.stringify({ keyWord: q });
    var url = 'https://api.tianditu.gov.cn/geocoder?ds=' + encodeURIComponent(ds) +
        '&tk=' + encodeURIComponent(key);
    return fetchJson(url, tmo).catch(function (e) {
        // 天地图对无效 tk 返回 HTTP 400，给出可操作的提示
        if (/^HTTP 40\d$/.test(e && e.message ? e.message : '')) {
            throw new Error('tk 无效（需「浏览器端」类型）');
        }
        throw e;
    }).then(function (j) {
        var loc = j && j.location;
        if (!loc || typeof loc.lon !== 'number' || typeof loc.lat !== 'number') {
            throw new Error('无匹配结果');
        }
        var score = j.score != null && !isNaN(+j.score) ? '，置信度 ' + Math.round(+j.score * 100) + '%' : '';
        return [{
            name: q,
            address: '天地图匹配' + score,
            bbox: null,
            lat: loc.lat,
            lng: loc.lon
        }];
    });
}

function geocode(q, onUpdate) {
    var pc = Geocode.parseCoords(q);
    if (pc) {
        var lat = pc.lat, lng = pc.lng, addr = '';
        if (pc.datum === 'gcj') {
            var w = Geocode.gcj02ToWgs84(lng, lat);
            lng = w[0]; lat = w[1];
            addr = '高德/腾讯拾取坐标（GCJ-02 已自动纠偏）';
        } else if (pc.datum === 'bd09') {
            var g = Geocode.bd09ToGcj02(lng, lat);
            var w2 = Geocode.gcj02ToWgs84(g[0], g[1]);
            lng = w2[0]; lat = w2[1];
            addr = '百度拾取坐标（BD-09 已自动纠偏）';
        } else {
            addr = pc.order === 'lnglat' ? '坐标（WGS-84，识别为「经度,纬度」顺序）' : '坐标点（免网络）';
        }
        return Promise.resolve([{
            name: lat.toFixed(5) + ', ' + lng.toFixed(5),
            address: addr,
            bbox: null,
            lat: lat,
            lng: lng,
            src: '坐标'
        }]);
    }
    var list = providerList();
    if (!list.length) {
        // 所有源都在「暂时连不上」名单里：立即失败，不再让用户等超时
        var e0 = new Error('地名服务暂时不可用（刚连不上，20 分钟内不再自动尝试）');
        e0.noSource = true;
        return Promise.reject(e0);
    }
    // 只剩免 key 的境外慢源：先问用户要不要等（否则就是干等 30~60 秒）
    var onlySlow = list.every(function (p) { return p.slow; });
    if (onlySlow && !state._slowOk) {
        return askSlowConsent(list).then(function (ok) {
            if (!ok) {
                var ec = new Error('已取消等待（免 key 源较慢）');
                ec.cancelled = true;
                throw ec;
            }
            state._slowOk = true; // 本次会话内不再重复询问
            return runGeoProviders(q, onUpdate, list);
        });
    }
    return runGeoProviders(q, onUpdate, list);
}

function askSlowConsent(list) {
    var names = list.map(function (p) { return p.src; }).join('、');
    return new Promise(function (resolve) {
        showDialog({
            title: '搜索源较慢',
            body:
                '<div class="dialog-note">当前只剩免 key 的境外源（' + esc(names) + '）。' +
                '它们在境内通常要 <b>30~60 秒</b> 才有响应（实测 Photon 约 48 秒）。<br><br>' +
                '更快的办法：<br>' +
                '· 在「搜索源设置」里配置 <b>高德 key</b>（免费，国内直连约 0.3 秒）<br>' +
                '· 或开启代理（Clash 等）走境外线路<br>' +
                '· 或直接用「粘贴坐标」手动定位</div>',
            buttons: [
                { label: '耐心等待', cls: 'primary', onClick: function () { resolve(true); } },
                { label: '不等待', onClick: function () { resolve(false); } }
            ]
        });
    });
}

function runGeoProviders(q, onUpdate, list) {
    return new Promise(function (resolve, reject) {
        var pending = list.length;
        var groups = [];
        var errs = [];
        var details = []; // 结构化失败原因：{ src, kind: timeout/network/empty/http }
        function publish() {
            // 按配置顺序合并（而非完成顺序）：先返回的源不能霸占去重先手
            var ordered = groups.slice().sort(function (a, b) { return a.idx - b.idx; });
            var merged = Geocode.mergeGeoResults(q, ordered, (CONFIG.GEOCODE.LIMIT || 6) * 2);
            if (onUpdate && merged.length) onUpdate(merged);
            return merged;
        }
        list.forEach(function (p) {
            var tmo = p.slow ? (CONFIG.GEOCODE.TIMEOUT_SLOW || 60000) : (CONFIG.GEOCODE.TIMEOUT || 10000);
            p.fn(q, tmo).then(function (res) {
                clearSourceFails(p.src);
                if (res && res.length) groups.push({ src: p.src, list: res, idx: p.idx });
                else {
                    errs.push(p.src + '：无结果');
                    details.push({ src: p.src, kind: 'empty' });
                }
            }, function (e) {
                noteSourceFail(p.src, e);
                var msg = (e && e.message) ? e.message : '失败';
                errs.push(p.src + '：' + msg);
                var kind = 'other';
                if (e && e.timeout) kind = 'timeout';
                else if (e && e.network) kind = 'network';
                else if (/^HTTP 4/.test(msg)) kind = 'http';
                details.push({ src: p.src, kind: kind, msg: msg });
            }).then(function () {
                pending--;
                if (!pending) {
                    if (!groups.length) {
                        var err = new Error(errs.join('；') || '全部搜索源无结果');
                        err.details = details;
                        reject(err);
                    } else resolve(publish());
                } else if (groups.length) {
                    publish();
                }
            });
        });
    });
}

function geoProbe() {
    try {
        var o = JSON.parse(localStorage.getItem(GEO_PROBE_KEY)) || null;
        if (!o || !o.ts || (Date.now() - o.ts) > GEO_PROBE_TTL) return {};
        return o.res || {};
    } catch (e) { return {}; }
}

function geoProbeSave(res) {
    try { localStorage.setItem(GEO_PROBE_KEY, JSON.stringify({ ts: Date.now(), res: res })); } catch (e) {}
}

function probeSources() {
    var q = CONFIG.GEOCODE.PROBE_QUERY || '北京';
    var jobs = [];
    Object.keys(GEO_PROVIDERS).forEach(function (name) {
        var p = GEO_PROVIDERS[name];
        if (p.keyStore && !geoKey(p.keyStore)) {
            jobs.push(Promise.resolve({ src: p.src, ok: false, ms: 0, kind: 'nokey' }));
            return;
        }
        var tmo = p.slow ? 15000 : 6000; // 体检不想久等：慢源 15s、快源 6s
        var t0 = Date.now();
        jobs.push(p.fn(q, tmo).then(function (res) {
            var ok = !!(res && res.length);
            return { src: p.src, ok: ok, ms: Date.now() - t0, kind: ok ? 'ok' : 'empty' };
        }, function (e) {
            var kind = 'other';
            if (e && e.timeout) kind = 'timeout';
            else if (e && e.network) kind = 'network';
            else if (/^HTTP 4/.test(e && e.message ? e.message : '')) kind = 'http';
            return { src: p.src, ok: false, ms: Date.now() - t0, kind: kind, msg: (e && e.message) || '失败' };
        }));
    });
    return Promise.all(jobs);
}

function geoProbeHtml(res) {
    return res.map(function (r) {
        var s = esc(r.src);
        if (r.kind === 'nokey') return s + '：需配置 key（免费，见上方说明）';
        if (r.ok) return s + '：✓ 可用，约 ' + (r.ms / 1000).toFixed(1) + ' 秒';
        if (r.kind === 'timeout') return s + '：⏱ 很慢（15 秒内没返回；这类源在境内可能要 30~60 秒）';
        if (r.kind === 'network') return s + '：✗ 连不上（TCP 不通，通常需要代理）';
        if (r.kind === 'http') return s + '：✗ 接口报错（' + esc(r.msg || '') + '）';
        if (r.kind === 'empty') return s + '：能连上但没返回结果';
        return s + '：✗ ' + esc(r.msg || '失败');
    }).join('<br>');
}

function noteSourceFail(src, e) {
    if (!e || (!e.timeout && !e.network)) return;
    var m = state._geoFails || (state._geoFails = {});
    m[src] = (m[src] || 0) + 1;
    markSourceDead(src); /* 记到磁盘：刷新页面后也不用再白等超时 */
}

function clearSourceFails(src) {
    if (state._geoFails) delete state._geoFails[src];
    var m = geoDeadMap();
    if (m[src]) {
        delete m[src];
        try { localStorage.setItem(GEO_DEAD_KEY, JSON.stringify(m)); } catch (e) {}
    }
}

function geoDeadMap() {
    try { return JSON.parse(localStorage.getItem(GEO_DEAD_KEY)) || {}; } catch (e) { return {}; }
}

function markSourceDead(src) {
    var m = geoDeadMap();
    m[src] = Date.now() + GEO_DEAD_TTL;
    try { localStorage.setItem(GEO_DEAD_KEY, JSON.stringify(m)); } catch (e) {}
}

function reviveSources() {
    try { localStorage.removeItem(GEO_DEAD_KEY); } catch (e) {}
    state._geoFails = {};
}

function sourceUnreachable(src) {
    var m = state._geoFails || {};
    if ((m[src] || 0) >= 2) return true;
    var d = geoDeadMap();
    return !!(d[src] && d[src] > Date.now());
}

function geoKey(which) {
    var v = '';
    try { v = localStorage.getItem(GEO_KEY_LS[which]) || ''; } catch (e) {}
    if (!v) v = which === 'amap' ? CONFIG.GEOCODE.AMAP_KEY : CONFIG.GEOCODE.TIANDITU_KEY;
    return String(v || '').trim();
}

function providerList() {
    var names = (CONFIG.GEOCODE.PROVIDERS || ['esri']).slice();
    // 填了 key（本机设置或 config.js）但没写进 PROVIDERS 的自动补到最前（兼容旧配置）
    if (geoKey('amap') && names.indexOf('amap') < 0) names.unshift('amap');
    if (geoKey('tianditu') && names.indexOf('tianditu') < 0) names.unshift('tianditu');
    var list = names.map(function (n, i) {
        var p = GEO_PROVIDERS[n];
        if (!p) return null;
        // idx = 配置顺序，合并去重时按它定优先级（完成顺序不可靠：慢的源未必准）
        return { src: p.src, fn: p.fn, keyStore: p.keyStore, slow: !!p.slow, idx: i };
    }).filter(Boolean).filter(function (p) {
        if (p.keyStore && !geoKey(p.keyStore)) return false; // 没填 key 的源不参与
        if (sourceUnreachable(p.src)) return false;          // 本会话连续失败被跳过的源不参与
        return true;
    });
    // 请求顺序按体检结果排：快的源先请求，结果先到先展示。
    // 注意 idx（合并优先级）不跟着变，仍是"高德/天地图的标准名优先"。
    var probe = geoProbe();
    list.sort(function (a, b) {
        var pa = probe[a.src], pb = probe[b.src];
        var sa = pa ? (pa.ok ? pa.ms : 999999) : 60000; // 没体检过的按中等对待
        var sb = pb ? (pb.ok ? pb.ms : 999999) : 60000;
        return sa - sb;
    });
    return list;
}

var GeoSearch = {
    geocode: geocode,
    providerList: providerList,
    probeSources: probeSources,
    geoProbeHtml: geoProbeHtml,
    geoProbeSave: geoProbeSave,
    reviveSources: reviveSources,
    geoKey: geoKey,
    geocodeAmap: geocodeAmap,
    geocodeTianditu: geocodeTianditu,
    state: state
};
if (typeof window !== 'undefined') window.GeoSearch = GeoSearch;
