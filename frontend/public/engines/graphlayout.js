// 亲属关系地图 — 人物关系图布局（族谱式，纯函数，不依赖 DOM，可直接 require 测试）
//
// 画法参考中国族谱 / 世系图：
//   · 代际自上而下分「世」，同一世并列，左侧标「第几世」；
//   · 夫妻相邻，中间一条婚线（男左女右）；
//   · 父母到子女用「下垂线 + 兄弟横杆」：从父母名框下缘垂到横杆，
//     横杆横跨同父母的子女，再分别垂到每个子女名框上缘；
//   · 其他旁系关系（伯父、堂兄弟等）用连线 + 关系字单独标注。
//
// 关系文字避让：
//   · 父母→子女的关系字每个「父母组合」只标一次（不再每个子女重复一遍）；
//   · 婚线不标字（双方称谓里已经有「配偶」）；
//   · 标签沿线段取多个候选点，避开名框、称谓文字与其他标签，选第一个不冲突的位置。

var GraphLayout = (function () {
    'use strict';

    // 称谓前的排行数（"23公" = 这一辈排第 23）：同辈按排行从左到右排。
    // 实现与 kinship.js 共用一份（node 里按需 require，浏览器里脚本顺序保证已加载）。
    var K = (typeof globalThis !== 'undefined' && globalThis.Kinship) ? globalThis.Kinship : null;
    if (!K && typeof require === 'function') {
        try { require('./kinship.js'); K = globalThis.Kinship; } catch (e) { K = null; }
    }
    function rankOf(name) { return K && K.rankOf ? K.rankOf(name) : null; }

    // 血亲判定统一走称谓引擎（Kinship.isBlood）：词表姻亲组 + 父系称谓约定，
    // 布局层不再自己维护一套本地词表。
    function rankNum(info, id) { return info[id] && info[id].rank != null ? info[id].rank : 999; }

    // 名字定世与 kinship.js 共用一份，避免两处关键字集不一致（老公/姑娘/姑爷等）。
    function nameGenOffset(name, titles) {
        return K && K.genFromName ? K.genFromName(name, titles) : null;
    }

    // 数值保留一位小数，r1 / r1v 共用这一份
    function round1(v) { return Math.round(v * 10) / 10; }

    var BOX_H = 36;          // 名框高度
    var TITLE_DY = 52;       // 称谓文字基线（相对名框顶部）
    var ROW_H = 136;         // 世与世之间的行距
    var MIN_TARGET_W = 560;  // 折行时的最小目标宽度（避免单个家庭单位被切断）
    var PAD_TOP = 46;
    var PAD_BOTTOM = 44;
    var PAD_X = 44;
    var LEFT_W = 60;         // 左侧「第几世」栏宽度
    var ROW_GAP = 30;        // 同世不同家庭之间的间距
    var COUPLE_GAP = 26;     // 夫妻名框间距（婚线长度）
    var MIN_W = 78;
    var MAX_W = 196;
    var LABEL_SIZE = 11;
    var LABEL_PAD = 3;

    var SPOUSE_TYPES = { '配偶': 1, '丈夫': 1, '妻子': 1, '老公': 1, '老婆': 1 };
    var FATHER_TYPES = { '父亲': 1, '母亲': 1 };
    var CHILD_TYPES = { '儿子': 1, '女儿': 1 };
    var SIBLING_TYPES = { '哥哥': 1, '弟弟': 1, '姐姐': 1, '妹妹': 1 };
    // 直系：父母 / 祖父母 / 子女 / 孙子女（不含配偶与兄弟姐妹）
    var LINEAL_TYPES = {
        '父亲': 1, '母亲': 1, '爷爷': 1, '奶奶': 1, '外公': 1, '外婆': 1, '大婆': 1,
        '儿子': 1, '女儿': 1, '孙子': 1, '孙女': 1, '外孙': 1, '外孙女': 1
    };
    var TYPE_ORDER = { '父亲': 0, '母亲': 1, '儿子': 2, '女儿': 3 };

    function pairKey(a, b) {
        return a < b ? a + '|' + b : b + '|' + a;
    }

    function sortTypes(list) {
        return list.slice().sort(function (a, b) {
            var oa = TYPE_ORDER[a] === undefined ? 99 : TYPE_ORDER[a];
            var ob = TYPE_ORDER[b] === undefined ? 99 : TYPE_ORDER[b];
            if (oa !== ob) return oa - ob;
            return 0;
        });
    }

    function textWidth(s, size) {
        s = String(s == null ? '' : s);
        var w = 0;
        for (var i = 0; i < s.length; i++) {
            w += s.charCodeAt(i) > 255 ? size : size * 0.56;
        }
        return w;
    }

    function fitText(s, size, maxW) {
        s = String(s == null ? '' : s);
        if (textWidth(s, size) <= maxW) return s;
        var out = '';
        for (var i = 0; i < s.length; i++) {
            if (textWidth(out + s.charAt(i) + '…', size) > maxW) break;
            out += s.charAt(i);
        }
        return out + '…';
    }

    // 关系归一化（先转化，后归类）：
    //   parents  : 父/母 → 子女（「父亲/母亲」正写和「儿子/女儿」反写都统一到这个方向）
    //   spouses  : 夫妻（无方向）
    //   siblings : 兄弟姐妹（无方向）
    //   kin      : 其他旁系（无方向）
    // 同一对人、同一类关系无论正反记几次，只留一条；原始 ri 全部收进 ris，供高亮使用。
    function normalizeRelations(relations, people) {
        var parents = [], parentMap = {};
        var spouses = [], spouseMap = {};
        var siblings = [], siblingMap = {};
        var kin = [], kinMap = {};

        function addItem(list, map, key, a, b) {
            var item = map[key];
            if (!item) {
                item = map[key] = { a: a, b: b, types: [], ris: [] };
                list.push(item);
            }
            return item;
        }

        function addType(item, type) {
            if (type && item.types.indexOf(type) < 0) item.types.push(type);
        }

        relations.forEach(function (r, ri) {
            if (!r || !people[r.from] || !people[r.to] || r.from === r.to) return;
            var type = String(r.type || '');
            var a = r.from, b = r.to;

            if (FATHER_TYPES[type]) {
                // 「A 是 B 的父亲/母亲」：A 是父辈
                var p = addItem(parents, parentMap, a + '>' + b, a, b);
                p.parentId = a;
                p.childId = b;
                if (!p.parentTypes) p.parentTypes = [];
                if (!p.childTypes) p.childTypes = [];
                if (p.parentTypes.indexOf(type) < 0) p.parentTypes.push(type);
                addType(p, type);
                if (p.ris.indexOf(ri) < 0) p.ris.push(ri);
            } else if (CHILD_TYPES[type]) {
                // 「A 是 B 的儿子/女儿」：B 是父辈
                var pc = addItem(parents, parentMap, b + '>' + a, b, a);
                pc.parentId = b;
                pc.childId = a;
                if (!pc.parentTypes) pc.parentTypes = [];
                if (!pc.childTypes) pc.childTypes = [];
                if (pc.childTypes.indexOf(type) < 0) pc.childTypes.push(type);
                addType(pc, type);
                if (pc.ris.indexOf(ri) < 0) pc.ris.push(ri);
            } else if (SPOUSE_TYPES[type]) {
                var sp = addItem(spouses, spouseMap, pairKey(a, b), a, b);
                addType(sp, type);
                if (sp.ris.indexOf(ri) < 0) sp.ris.push(ri);
            } else if (SIBLING_TYPES[type]) {
                var sb = addItem(siblings, siblingMap, pairKey(a, b), a, b);
                addType(sb, type);
                if (sb.ris.indexOf(ri) < 0) sb.ris.push(ri);
            } else {
                var kn = addItem(kin, kinMap, pairKey(a, b), a, b);
                addType(kn, type);
                if (kn.ris.indexOf(ri) < 0) kn.ris.push(ri);
            }
        });

        // 父母→子女这条线的关系字：有「父亲/母亲」正写时优先用正写，
        // 只有反写「儿子/女儿」时再用反写；同一对关系正反都记了也不会出现「父亲·儿子」。
        parents.forEach(function (p) {
            p.displayTypes = sortTypes(p.parentTypes && p.parentTypes.length ? p.parentTypes : p.childTypes);
        });

        return { parents: parents, spouses: spouses, siblings: siblings, kin: kin };
    }


    /* ---------- 蛛网/放射布局（radial） ----------
       中心 = 「我」，每往外一圈 = 关系链多一步：
       第 1 圈：父母、配偶、子女、兄弟姐妹（只登记了共同父母时，兄弟姐妹也算 1 步）
       第 2 圈：祖父母、孙子女、伯叔姑舅姨、侄甥、姻亲父母
       第 3 圈起：堂表兄弟姐妹等更远关系；没有任何关系边的放最外圈「未连通」。
       角度先按 BFS 家族分支分配，再按圈内名框宽度做间距修正，保证不叠字。 */

    var R_NODE_H = 30;
    var R_MIN_W = 56;
    var R_MAX_W = 176;
    var R_NODE_GAP = 16;
    var R_RING_GAP = 118;
    var R_FIRST_RING = 148;
    var R_CANVAS_PAD = 56;
    var R_TAU = Math.PI * 2;
    var R_START = Math.PI * 1.5; // 从正上方开始，顺时针排家族分支

    function normAngle(a) {
        a = a % R_TAU;
        return a < 0 ? a + R_TAU : a;
    }

    function radial(input) {
        input = input || {};
        var persons = input.persons || [];
        var relations = input.relations || [];
        var labels = input.labels || {};
        var rootId = input.rootId || null;
        var groupByPlace = !!input.groupByPlace; // 按地点分树：每地点一棵、根连我、各占一扇区
        var placeRoots = [];  // 各地点连「我」的人：该地点辈分最大的男性（无男性才退最高辈树根）
        var placeTreeParent = {}; // 按地点分树时每人对应的父节点（供画"根→子→孙"树线用）

        /* ---------- 1. 收集：所有人先进 info（没连通的人也要画在最外圈） ---------- */
        var people = {};
        var info = {};
        var order = 0;

        persons.forEach(function (p) {
            if (!p || !p.id) return;
            people[p.id] = p;
            var l = labels[p.id];
            var title = l ? (l.label || '') : '';
            // 框下黄色称谓已不再显示，宽度只按名框算——不可见的长路径称谓
            // （如「9叔的父亲的儿女」）不应撑大半径/扇区/推开间距。
            var w = Math.min(R_MAX_W, Math.max(R_MIN_W, textWidth(p.name, 12) + 24));
            info[p.id] = {
                id: p.id,
                name: p.name || '',
                nameText: fitText(p.name || '', 12, w - 12),
                title: title,
                titleText: '',
                titleW: w,
                alias: l && l.alias ? l.alias : [],
                titles: p.titles || [],
                labelGen: l && typeof l.gen === 'number' ? l.gen : null,
                gender: p.gender || '',
                placeId: p.placeId != null ? p.placeId : null,
                rank: rankOf(p.name),
                blood: K && K.isBlood ? K.isBlood(p.name) : true,
                isRoot: p.id === rootId,
                order: order++,
                w: w,
                h: R_NODE_H,
                depth: null,
                gen: null,
                angle: 0,
                angled: false,
                r: 0,
                x: 0,
                y: 0,
                unreach: false
            };
        });

        if (!rootId || !info[rootId]) {
            var firstId = null;
            persons.forEach(function (p) {
                if (firstId === null && p && info[p.id]) firstId = p.id;
            });
            rootId = firstId;
        }
        if (!rootId) {
            return {
                width: 0, height: 0, center: { x: 0, y: 0 }, rings: [],
                nodes: [], edges: [], labels: [], maxDepth: 0, boxH: R_NODE_H
            };
        }
        info[rootId].isRoot = true;

        /* ---------- 2. 转化：关系归一化后建邻接表（兄弟姐妹按共同父母补边） ---------- */
        var norm = normalizeRelations(relations, people);
        var adj = {};
        var linealPair = {};
        relations.forEach(function (r) {
            if (r && LINEAL_TYPES[r.type]) linealPair[pairKey(r.from, r.to)] = true;
        });

        function addAdj(a, b, prio, kind) {
            if (!info[a] || !info[b] || a === b) return;
            var list = adj[a] || (adj[a] = []);
            for (var i = 0; i < list.length; i++) {
                if (list[i].id === b) {
                    if (prio < list[i].prio) { list[i].prio = prio; list[i].kind = kind; }
                    return;
                }
            }
            list.push({ id: b, prio: prio, kind: kind });
        }

        norm.parents.forEach(function (l) {
            addAdj(l.parentId, l.childId, 0, 'parent');
            addAdj(l.childId, l.parentId, 0, 'parent');
        });
        norm.spouses.forEach(function (l) {
            addAdj(l.a, l.b, 1, 'spouse');
            addAdj(l.b, l.a, 1, 'spouse');
        });
        norm.siblings.forEach(function (l) {
            addAdj(l.a, l.b, 3, 'sibling');
            addAdj(l.b, l.a, 3, 'sibling');
        });
        norm.kin.forEach(function (l) {
            addAdj(l.a, l.b, 4, 'kin');
            addAdj(l.b, l.a, 4, 'kin');
        });

        // 只登记了「父亲/母亲」的兄弟姐妹：补一条 1 步边，避免哥哥被算成第 2 圈
        var kidsByParent = {};
        norm.parents.forEach(function (l) {
            (kidsByParent[l.parentId] = kidsByParent[l.parentId] || []).push(l.childId);
        });
        Object.keys(kidsByParent).forEach(function (pid) {
            var kids = kidsByParent[pid];
            for (var i = 0; i < kids.length; i++) {
                for (var j = i + 1; j < kids.length; j++) {
                    addAdj(kids[i], kids[j], 3, 'sibling');
                    addAdj(kids[j], kids[i], 3, 'sibling');
                }
            }
        });

        // 「我」的直系分类：用于决定蛛网朝向（父母在上、配偶在右、子女在下、兄弟姐妹在左）
        var rootKind = {};
        norm.parents.forEach(function (l) {
            if (l.childId === rootId) rootKind[l.parentId] = 'parent';
            if (l.parentId === rootId) rootKind[l.childId] = 'child';
        });
        norm.spouses.forEach(function (l) {
            if (l.a === rootId) rootKind[l.b] = rootKind[l.b] || 'spouse';
            if (l.b === rootId) rootKind[l.a] = rootKind[l.a] || 'spouse';
        });
        norm.siblings.forEach(function (l) {
            if (l.a === rootId) rootKind[l.b] = rootKind[l.b] || 'sibling';
            if (l.b === rootId) rootKind[l.a] = rootKind[l.a] || 'sibling';
        });
        Object.keys(kidsByParent).forEach(function (pid) {
            var kids = kidsByParent[pid];
            for (var i = 0; i < kids.length; i++) {
                for (var j = i + 1; j < kids.length; j++) {
                    if (kids[i] === rootId) rootKind[kids[j]] = rootKind[kids[j]] || 'sibling';
                    if (kids[j] === rootId) rootKind[kids[i]] = rootKind[kids[i]] || 'sibling';
                }
            }
        });

        function rootNbrPrio(entry) {
            var k = rootKind[entry.id];
            if (k === 'parent') return 0;
            if (k === 'spouse') return 1;
            if (k === 'child') return 2;
            if (k === 'sibling') return 3;
            return 4;
        }

        /* ---------- 3. 角度用的 BFS 树 + 圈层改按「辈分」排 ----------
           圆心仍是「我」，但其他人的圈层不再按关系步数，而是按辈分：
           辈分越高（gen 越小，如爷爷 -2）越靠近圆心；一世 = 最高辈。
           BFS 树只用来决定同一家族分支的角度，不再决定半径。 */

        var bfs = {};
        var treeParent = {};
        var treeChildren = {};
        var queue = [rootId];
        var head = 0;
        bfs[rootId] = 0;
        treeParent[rootId] = null;

        while (head < queue.length) {
            var cur = queue[head++];
            var nbrs = (adj[cur] || []).slice().sort(function (a, b) {
                // 「我」的邻居按直系优先级排：父母 → 配偶 → 子女 → 兄弟姐妹 → 其他
                var pa = cur === rootId ? rootNbrPrio(a) : a.prio;
                var pb = cur === rootId ? rootNbrPrio(b) : b.prio;
                if (pa !== pb) return pa - pb;
                return info[a.id].order - info[b.id].order;
            });
            for (var ni = 0; ni < nbrs.length; ni++) {
                var nid = nbrs[ni].id;
                if (bfs[nid] !== undefined) continue;
                bfs[nid] = bfs[cur] + 1;
                treeParent[nid] = cur;
                (treeChildren[cur] = treeChildren[cur] || []).push(nid);
                queue.push(nid);
            }
        }

        // 称谓推算没覆盖到的人（包括未连通的），用手填称谓 / 名字关键字兜底估辈分
        function estimateGen(n) {
            var srcs = (n.titles || []).concat([n.name]);
            for (var i = 0; i < srcs.length; i++) {
                var s = String(srcs[i] == null ? '' : srcs[i]).trim();
                if (!s) continue;
                if (K && typeof K.titleDelta === 'function') {
                    var d = K.titleDelta(s);
                    if (typeof d === 'number' && !isNaN(d) && d !== 0) return d;
                }
                var off = nameGenOffset(s);
                if (off !== null) return off;
            }
            return null;
        }

        var genValues = [];
        // 标准称谓（父亲/母亲/配偶/哥哥…）的关系路径可信，用关系算出的世代；
        // 关系 type 写成原始名字（如「15公」「大爹」）时不可信，退回名字关键字。
        var KNOWN_TYPES = {};
        if (K && K.TYPE_GROUPS) {
            K.TYPE_GROUPS.forEach(function (g) {
                g.types.forEach(function (t) {
                    KNOWN_TYPES[t] = 1;
                    if (K.canonicalTitle) KNOWN_TYPES[K.canonicalTitle(t)] = 1;
                });
            });
        }
        function isStandardPath(lab) {
            if (!lab || !lab.path || !lab.path.length) return false;
            for (var i = 0; i < lab.path.length; i++) {
                var w = String(lab.path[i] == null ? '' : lab.path[i]).trim();
                if (!w) return false;
                var c = K && K.canonicalTitle ? K.canonicalTitle(w) : w;
                if (!KNOWN_TYPES[w] && !KNOWN_TYPES[c]) return false;
            }
            return true;
        }
        Object.keys(info).forEach(function (id) {
            var n = info[id];
            var nameGen = estimateGen(n);
            var relationGen = (bfs[id] !== undefined && n.labelGen != null && isStandardPath(labels[id]))
                ? n.labelGen : null;
            n.gen = relationGen != null ? relationGen : (nameGen != null ? nameGen : n.labelGen);
            if (id !== rootId && n.gen != null && genValues.indexOf(n.gen) < 0) genValues.push(n.gen);
        });
        genValues.sort(function (a, b) { return a - b; }); // 最小 = 最高辈（一世）
        var genRing = {};
        genValues.forEach(function (g, i) { genRing[g] = i + 1; });
        var unknownRing = genValues.length + 1;
        var unknownIds = [];

        Object.keys(info).forEach(function (id) {
            var n = info[id];
            if (id === rootId) {
                n.gen = 0;
                n.depth = 0;
            } else if (n.gen == null) {
                n.depth = unknownRing;
                n.unreach = true;
                unknownIds.push(id);
            } else {
                n.depth = genRing[n.gen];
                n.unreach = bfs[id] === undefined;
            }
        });
        var unreachIds = Object.keys(info).filter(function (id) { return info[id].unreach; });

        // 按地点分树时，自动推断配偶：同地点 + 同排行 + 同辈 + 一男一女 → 配成夫妻。
        // 即使 relations 里没有配偶边，也让夫妻相邻并画出婚线。
        var placeSpouses = [];   // [aId, bId] 对
        var spouseOfLocal = {};
        // 数据里已有配偶的人先占位：不参与自动推断，避免重婚（推断出第二条婚线）
        norm.spouses.forEach(function (l) {
            spouseOfLocal[l.a] = l.b;
            spouseOfLocal[l.b] = l.a;
        });
        if (groupByPlace) {
            var pairMap = {};
            Object.keys(info).forEach(function (id) {
                if (id === rootId) return;
                var n = info[id];
                if (!n.gender) return;
                var rk = n.rank == null ? 'x' : String(n.rank);
                var key = (n.placeId || 'none') + '|' + rk + '|' + (n.gen == null ? 'x' : n.gen);
                (pairMap[key] = pairMap[key] || { m: [], f: [] })[n.gender === 'm' ? 'm' : 'f'].push(id);
            });
            Object.keys(pairMap).forEach(function (key) {
                var g = pairMap[key];
                var max = Math.min(g.m.length, g.f.length);
                for (var i = 0; i < max; i++) {
                    var a = g.m[i], b = g.f[i];
                    if (spouseOfLocal[a] || spouseOfLocal[b]) continue;
                    // 只有「可成对称谓」（公/婆、爹/妈、叔/婶…）才自动配夫妻：
                    // 兄妹（叔爹+姑妈）、认不出的人都不会被乱配；与数据层同一套白名单。
                    if (!(K && K.spouseTitle && K.spouseTitle(info[a].name) && K.spouseTitle(info[b].name))) continue;
                    spouseOfLocal[a] = b; spouseOfLocal[b] = a;
                    placeSpouses.push([a, b]);
                }
            });
        }

        // 摆位用的父节点：同地址时仍优先挂同址长辈；非同址时默认挂到直系亲属
        // （父母/祖父母/子女/孙子女）分支下。只改角度树，不写回关系数据。
        // 按辈分从高到低确定父节点，保证不会成环。
        var placed = {};
        placed[rootId] = true;
        var orderIds = Object.keys(bfs).filter(function (id) { return id !== rootId; });
        orderIds.sort(function (a, b) {
            var ga = info[a].gen == null ? 99 : info[a].gen;
            var gb = info[b].gen == null ? 99 : info[b].gen;
            return ga - gb || bfs[a] - bfs[b] || info[a].order - info[b].order;
        });
        var parentScore = {};
        // 「我」的直系邻居（父母/配偶/子女/兄弟姐妹）仍直接挂在圆心，
        // 保证父母在上、配偶在右、子女在下、兄弟姐妹在左的朝向不变。
        Object.keys(bfs).forEach(function (id) {
            if (id !== rootId && bfs[id] === 1) {
                parentScore[id] = rootId;
                placed[id] = true;
            }
        });
        orderIds.forEach(function (id) {
            if (placed[id]) return; // 已在上面固定在圆心
            var self = info[id];
            var best = null;
            (adj[id] || []).forEach(function (entry) {
                var nb = entry.id;
                if (!placed[nb] && nb !== rootId) return; // 父节点必须先确定，避免成环
                var n = info[nb];
                var lineal = !!(linealPair[pairKey(id, nb)] || linealPair[pairKey(nb, id)]);
                var elder = n.gen != null && self.gen != null && n.gen < self.gen;
                var samePlaceElder = n.placeId != null && n.placeId === self.placeId && elder;
                // 非同址时默认挂靠直系亲属，不限制长辈/晚辈（布局需要）
                var score = samePlaceElder ? 0 : (lineal ? 1 : 2);
                var cand = {
                    id: nb, score: score,
                    gen: n.gen == null ? 99 : n.gen,
                    bfs: bfs[nb] == null ? 99 : bfs[nb],
                    order: n.order
                };
                if (!best || cand.score < best.score ||
                    (cand.score === best.score && (cand.gen < best.gen ||
                        (cand.gen === best.gen && cand.bfs < best.bfs)))) best = cand;
            });
            parentScore[id] = best ? best.id : rootId;
            placed[id] = true;
        });
        treeChildren = {};
        Object.keys(parentScore).forEach(function (id) {
            treeParent[id] = parentScore[id];
            (treeChildren[parentScore[id]] = treeChildren[parentScore[id]] || []).push(id);
        });

        /* ---------- 4. 角度：按家族分支分扇区，再按圈内宽度推开 ---------- */
        var weight = {};
        function calcWeight(id) {
            if (weight[id] !== undefined) return weight[id];
            var total = 1;
            (treeChildren[id] || []).forEach(function (cid) { total += calcWeight(cid); });
            weight[id] = total;
            return total;
        }
        calcWeight(rootId);

        // 第 1 圈按「直系分类」定向：父母在上、配偶在右、子女在下、兄弟姐妹在左。
        // 每一组围绕自己的方向均匀铺开，组内人越多扇区越大；其余直系关系
        // （例如直接登记成「堂兄弟」的人）填进剩下的空档，没空档就绕整圈均分。
        var ROOT_DIR = {
            parent: Math.PI * 1.5,
            spouse: 0,
            child: Math.PI * 0.5,
            sibling: Math.PI
        };
        var ROOT_MIN_STEP = 0.62; // 第 1 圈相邻两人的最小角度，约 36°

        function subtreeSpan(id) {
            return Math.max(0.5, Math.min(1.7, (weight[id] - 1) * 0.42 + 0.5));
        }

        // 把某个分支的后代铺在它自己的角度附近，子女人数/子树越大分到的角度越宽
        function assignDescendants(id, center, span) {
            var kids = treeChildren[id] || [];
            if (!kids.length) return;
            var total = 0;
            kids.forEach(function (k) { total += weight[k]; });
            var cursor = center - span / 2;
            kids.forEach(function (k) {
                var share = total ? span * (weight[k] / total) : 0;
                info[k].angle = cursor + share / 2;
                info[k].angled = true;
                assignDescendants(k, info[k].angle, Math.max(0.45, share * 0.92));
                cursor += share;
            });
        }

        function freeArcs(blocked) {
            var list = [];
            blocked.forEach(function (o) {
                var s = o.center - o.half;
                var e = o.center + o.half;
                while (s < 0) { s += R_TAU; e += R_TAU; }
                s = s % R_TAU;
                e = e % R_TAU;
                if (e < s) {
                    list.push([s, R_TAU]);
                    list.push([0, e]);
                } else {
                    list.push([s, e]);
                }
            });
            list.sort(function (a, b) { return a[0] - b[0]; });
            var out = [];
            var cursor = 0;
            list.forEach(function (b) {
                if (b[0] > cursor + 1e-6) out.push([cursor, b[0]]);
                if (b[1] > cursor) cursor = b[1];
            });
            if (cursor < R_TAU - 1e-6) out.push([cursor, R_TAU]);
            return out;
        }

        function angleInFreeArcs(arcs, pos) {
            for (var i = 0; i < arcs.length; i++) {
                var len = arcs[i][1] - arcs[i][0];
                if (pos <= len || i === arcs.length - 1) return arcs[i][0] + Math.min(pos, len);
                pos -= len;
            }
            return R_START;
        }

        function assignRootAngles() {
            var kids = treeChildren[rootId] || [];
            if (!kids.length) return;
            var groups = { parent: [], spouse: [], child: [], sibling: [], other: [] };
            kids.forEach(function (id) {
                var kind = rootKind[id] || 'other';
                (groups[kind] || groups.other).push(id);
            });

            var occupied = [];
            ['parent', 'spouse', 'child', 'sibling'].forEach(function (kind) {
                var list = groups[kind];
                if (!list.length) return;
                var center = ROOT_DIR[kind];
                var spread = list.length <= 1 ? 0 : Math.min(Math.PI * 0.8, list.length * ROOT_MIN_STEP);
                list.forEach(function (id, i) {
                    info[id].angle = spread
                        ? center - spread / 2 + spread * ((i + 0.5) / list.length)
                        : center;
                    info[id].angled = true;
                    assignDescendants(id, info[id].angle, subtreeSpan(id));
                });
                occupied.push({ center: center, half: spread / 2 + 0.1 });
            });

            if (groups.other.length) {
                var arcs = occupied.length ? freeArcs(occupied) : [[0, R_TAU]];
                var totalFree = 0;
                arcs.forEach(function (a) { totalFree += a[1] - a[0]; });
                groups.other.forEach(function (id, i) {
                    var angle = totalFree > 1e-6
                        ? angleInFreeArcs(arcs, totalFree * ((i + 0.5) / groups.other.length))
                        : R_START + R_TAU * (i / groups.other.length);
                    info[id].angle = angle;
                    info[id].angled = true;
                    assignDescendants(id, angle, subtreeSpan(id));
                });
            }
        }

        // 按地点分树的角度分配：每个地点一棵树、各占一个扇区。
        function assignPlaceTreeAngles() {
            // 1) 按地点分组（无地点的人单独一组）
            var groups = {};
            Object.keys(info).forEach(function (id) {
                if (id === rootId) return;
                var pid = info[id].placeId == null ? '__nolocation__' : info[id].placeId;
                (groups[pid] = groups[pid] || []).push(id);
            });
            var groupKeys = Object.keys(groups).sort(function (a, b) {
                if (a === '__nolocation__') return 1;
                if (b === '__nolocation__') return -1;
                return groups[a][0] - groups[b][0]; // 按首次出现顺序
            });
            if (!groupKeys.length) return;

            // 2) 每组选根：最高辈男性 → 最高辈女性 → 往下推排行最大男性
            function genOf(id) {
                var g = info[id].gen;
                return g == null ? 99 : g;
            }
            function pickRoot(ids) {
                var minGen = Math.min.apply(null, ids.map(genOf));
                var top = ids.filter(function (id) { return genOf(id) === minGen; });
                var male = top.filter(function (id) { return info[id].gender === 'm'; });
                if (male.length) return male.sort(function (a, b) { return rankNum(info, a) - rankNum(info, b) || info[a].order - info[b].order; })[0];
                var female = top.filter(function (id) { return info[id].gender === 'f'; });
                if (female.length) return female.sort(function (a, b) { return rankNum(info, a) - rankNum(info, b) || info[a].order - info[b].order; })[0];
                // 最高辈没有男女标注：往下推，选排行最大的男性（rank 最小，null 排最后）
                var males = ids.filter(function (id) { return info[id].gender === 'm'; });
                males.sort(function (a, b) {
                    var ra = info[a].rank == null ? 999 : info[a].rank;
                    var rb = info[b].rank == null ? 999 : info[b].rank;
                    return ra - rb || genOf(a) - genOf(b) || info[a].order - info[b].order;
                });
                return males[0] || ids.slice().sort(function (a, b) { return genOf(a) - genOf(b) || info[a].order - info[b].order; })[0];
            }

            // 3) 每组内按「辈分」建父子链（不依赖跨地点关系）：
            //    最高辈为根；其他人挂到同地点里 gen 比自己高一层的长辈（排行靠前者优先），
            //    没有恰好高一辈的就往上找最近的长辈，都没有挂到根。这样树状结构只由地点内辈分决定。
            var groupRoots = {};
            var pTreeParent = {};
            var pTreeChildren = {};
            var pWeight = {};
            function pCalcW(id) {
                if (pWeight[id] !== undefined) return pWeight[id];
                var total = 1;
                (pTreeChildren[id] || []).forEach(function (c) { total += pCalcW(c); });
                pWeight[id] = total;
                return total;
            }
            groupKeys.forEach(function (key) {
                var ids = groups[key];
                var root = pickRoot(ids);
                groupRoots[key] = root;
                // 连「我」的人固定选该地点辈分最大的男性。不直接用树根：
                // 最高辈只有女性时树根是她，但连我仍要往下选最老的男性；
                // 树根保持最高辈，父子线方向才不会倒过来。
                var anchor = ids.filter(function (id) { return info[id].gender === 'm'; }).sort(function (a, b) {
                    return genOf(a) - genOf(b) || rankNum(info, a) - rankNum(info, b) || info[a].order - info[b].order;
                })[0] || root;
                placeRoots.push(anchor);
                // 其余人按 gen 从小到大（长辈先挂）排序
                var rest = ids.filter(function (id) { return id !== root; }).sort(function (a, b) {
                    return genOf(a) - genOf(b) || rankNum(info, a) - rankNum(info, b) || info[a].order - info[b].order;
                });
                var attached = {};
                attached[root] = true;
                rest.forEach(function (id) {
                    var myGen = genOf(id);
                    var cand = null;
                    // 先找同地点里 gen 恰好比我小一辈、且已挂好的长辈
                    var elders = ids.filter(function (e) {
                        return attached[e] && genOf(e) < myGen;
                    }).sort(function (a, b) {
                        var da = myGen - genOf(a), db = myGen - genOf(b);
                        if (da !== db) return da - db; // 优先恰好高一辈
                        return rankNum(info, a) - rankNum(info, b) || info[a].order - info[b].order;
                    });
                    cand = elders[0] || root;
                    pTreeParent[id] = cand;
                    // 父子线只连血亲：姻亲（嫁进来的妈/娘/婶、娶进来的姑丈等）
                    // 通过婚线进入家族，不挂到长辈下面当子女。
                    // 但仍放进 pTreeChildren 参与角度分配（配偶摆位会把他/她挪到配偶旁）。
                    if (info[id].blood && info[cand].blood) placeTreeParent[id] = cand;
                    (pTreeChildren[cand] = pTreeChildren[cand] || []).push(id);
                    attached[id] = true;
                });
                pCalcW(root);
            });

            // 4) 扇区分配：按各地点人数加权（人多的扇区宽），而不是简单均分
            //    先算每组在各圈的最大人数，决定该组需要的角度宽度
            function placeSubtree(id, center, span) {
                info[id].angle = center;
                info[id].angled = true;
                var kids = pTreeChildren[id] || [];
                if (!kids.length) return;
                var total = 0;
                kids.forEach(function (k) { total += pWeight[k]; });
                var cursor = center - span / 2;
                kids.forEach(function (k) {
                    var share = total ? span * (pWeight[k] / total) : 0;
                    // 不再给最小扇区设下限：子节点极多时下限之和会超过父 span，
                    // 导致跨组角度重叠。packRing 会负责把同圈名框推开。
                    placeSubtree(k, cursor + share / 2, Math.max(0, share));
                    cursor += share;
                });
            }
            // 每组需求 = 该组"人数最多的那一圈"的名框总宽 / 平均半径；再换算成角度份额
            var groupDemand = {};
            groupKeys.forEach(function (key) {
                var ids = groups[key];
                var byGen = {};
                ids.forEach(function (id) {
                    var g = info[id].gen == null ? 99 : info[id].gen;
                    (byGen[g] = byGen[g] || []).push(info[id]);
                });
                var maxNeed = 1;
                Object.keys(byGen).forEach(function (g) {
                    var sum = 0;
                    byGen[g].forEach(function (n) { sum += n.titleW + R_NODE_GAP; });
                    if (sum > maxNeed) maxNeed = sum;
                });
                groupDemand[key] = maxNeed;
            });
            var totalDemand = 0;
            groupKeys.forEach(function (key) { totalDemand += groupDemand[key]; });
            var angleCursor = R_START;
            groupKeys.forEach(function (key) {
                var share = totalDemand ? R_TAU * (groupDemand[key] / totalDemand) : R_TAU / groupKeys.length;
                var center = angleCursor + share / 2;
                placeSubtree(groupRoots[key], center, share * 0.96);
                angleCursor += share;
            });
        }

        if (groupByPlace) assignPlaceTreeAngles();
        else assignRootAngles();

        var ringMap = {};
        Object.keys(info).forEach(function (id) {
            var d = info[id].depth;
            (ringMap[d] = ringMap[d] || []).push(id);
        });
        var depths = Object.keys(ringMap).map(Number).sort(function (a, b) { return a - b; });
        var radius = {};
        var prevR = 0;

        depths.forEach(function (d) {
            var ids = ringMap[d];
            var sumW = 0;
            ids.forEach(function (id) { sumW += info[id].titleW + R_NODE_GAP; });
            // 预留足够周长为 packRing 推开名框：地点分树时同圈人更多，系数要更宽松
            var need = (sumW * (groupByPlace ? 1.5 : 1.08)) / R_TAU;
            var r;
            if (d === 0) {
                r = 0;
            } else if (prevR <= 0) {
                r = Math.max(R_FIRST_RING, need);
            } else {
                r = Math.max(prevR + (unknownIds.length && d === unknownRing ? R_RING_GAP + 26 : R_RING_GAP), need);
            }
            radius[d] = r;
            if (d > 0) prevR = r;
        });

        // 没有角度的人（未连通 / 辈分未知）：在各圈内均匀铺开，不占家族分支的角度
        var noAngleIds = Object.keys(info).filter(function (id) {
            return id !== rootId && !info[id].angled;
        });
        if (noAngleIds.length) {
            var byRing = {};
            noAngleIds.forEach(function (id) {
                (byRing[info[id].depth] = byRing[info[id].depth] || []).push(id);
            });
            Object.keys(byRing).forEach(function (d) {
                var list = byRing[d];
                list.forEach(function (id, i) {
                    info[id].angle = R_START + (i / Math.max(1, list.length)) * R_TAU;
                });
            });
        }

        // 同一圈内按角序排好，再把间距不足的相邻名框推开。
        // 不能成对互推——那样会互相穿过、顺序打乱（12 个哥哥时曾叠框）。
        // 做法：从当前最大的空档处剪开圆环，沿角序只向后扩，再把整段平移回原来的中心。
        function packRing(ids, r) {
            if (!ids.length || r <= 0) return;
            ids.forEach(function (id) { info[id].angle = normAngle(info[id].angle); });
            ids.sort(function (a, b) { return info[a].angle - info[b].angle; });
            if (ids.length < 2) return;
            var n = ids.length;
            var cut = 0;
            var maxGap = -1;
            for (var i = 0; i < n; i++) {
                var a0 = info[ids[i]].angle;
                var b0 = info[ids[(i + 1) % n]].angle;
                var g0 = b0 - a0;
                if (i === n - 1) g0 += R_TAU;
                if (g0 < 0) g0 += R_TAU;
                if (g0 > maxGap) {
                    maxGap = g0;
                    cut = i;
                }
            }
            var seq = ids.slice(cut + 1).concat(ids.slice(0, cut + 1));
            var angles = [];
            seq.forEach(function (id) { angles.push(normAngle(info[id].angle)); });
            for (var ui = 1; ui < n; ui++) {
                while (angles[ui] < angles[ui - 1]) angles[ui] += R_TAU;
            }
            var oldCenter = (angles[0] + angles[n - 1]) / 2;
            for (var pi = 1; pi < n; pi++) {
                var prev = info[seq[pi - 1]];
                var cur = info[seq[pi]];
                var req = ((prev.titleW + cur.titleW) / 2 + R_NODE_GAP) / r;
                angles[pi] = Math.max(angles[pi], angles[pi - 1] + req);
            }
            var shift = oldCenter - (angles[0] + angles[n - 1]) / 2;
            seq.forEach(function (id, idx) {
                info[id].angle = normAngle(angles[idx] + shift);
            });
        }

        depths.forEach(function (d) {
            if (d > 0) packRing(ringMap[d], radius[d]);
        });

        // 外圈整体旋转，尽量让子女/配偶正对内侧的家人（第 1 圈保持从正上方开始的固定朝向）。
        // groupByPlace 时只做小幅松弛，避免打乱地点扇区。
        function rotateRing(ids, d, maxOff) {
            if (!ids.length || d <= 1) return;
            var range = maxOff || Math.PI;
            var steps = maxOff ? 24 : 72;
            var bestOff = 0;
            var bestScore = Infinity;
            for (var step = 0; step <= steps; step++) {
                var off = -range + step * (2 * range / steps);
                var score = 0;
                ids.forEach(function (id) {
                    var a = info[id];
                    (adj[id] || []).forEach(function (nb) {
                        var b = info[nb.id];
                        if (!b || b.depth == null || b.depth >= d) return;
                        var w = nb.kind === 'spouse' ? 2.2 : (nb.kind === 'parent' ? 1.4 : 0.7);
                        score += (1 - Math.cos(a.angle + off - b.angle)) * w;
                    });
                });
                if (score < bestScore - 1e-9) {
                    bestScore = score;
                    bestOff = off;
                }
            }
            ids.forEach(function (id) { info[id].angle += bestOff; });
        }
        depths.forEach(function (d) {
            if (d > 0) rotateRing(ringMap[d], d, groupByPlace ? 0.12 : 0);
        });

        // 配偶摆一起：把每对夫妻的角度调成相邻（同 gen 同半径），然后重新 pack 保证不重叠
        if (groupByPlace && placeSpouses.length) {
            placeSpouses.forEach(function (pair) {
                var a = info[pair[0]], b = info[pair[1]];
                if (!a || !b || a.gen !== b.gen) return;
                // 以男方角度为基准，女方放到紧邻（角度差 = 两人名框半宽和 / 半径）
                var r = radius[a.depth] || R_FIRST_RING;
                var delta = ((a.titleW + b.titleW) / 2 + R_NODE_GAP * 0.5) / r;
                b.angle = a.angle + delta;
                b.angled = true;
            });
            // 重新 pack 各圈，消除因对齐产生的重叠（保序推开、平移回中心）
            depths.forEach(function (d) {
                if (d > 0 && ringMap[d] && ringMap[d].length) packRing(ringMap[d], radius[d]);
            });
        }

        /* ---------- 5. 落坐标：方形画布，中心固定为「我」 ---------- */
        var maxR = 0;
        depths.forEach(function (d) { if (radius[d] > maxR) maxR = radius[d]; });
        var half = maxR + R_CANVAS_PAD;
        Object.keys(info).forEach(function (id) {
            var n = info[id];
            var halfW = Math.max(n.w, n.titleW) / 2;
            half = Math.max(half, radius[n.depth] + halfW + 34, n.h / 2 + 54);
        });
        var size = Math.max(400, Math.ceil(half * 2));
        var width = size;
        var height = size;
        var cx = width / 2;
        var cy = height / 2;

        Object.keys(info).forEach(function (id) {
            var n = info[id];
            n.angle = normAngle(n.angle);
            n.r = radius[n.depth] || 0;
            n.x = cx + Math.cos(n.angle) * n.r;
            n.y = cy + Math.sin(n.angle) * n.r;
        });

        var rings = [];
        depths.forEach(function (d) {
            if (d === 0) return;
            var isUnknown = d === unknownRing;
            rings.push({
                depth: d,
                r: radius[d],
                unreach: isUnknown,
                gen: genValues[d - 1] != null ? genValues[d - 1] : null,
                label: isUnknown ? '未连通' : (chineseNum(d) + '世')
            });
        });

        /* ---------- 6. 连线：同圈关系走外弧，跨圈关系走径向-弧-径向 ---------- */
        var edges = [];
        var bundleRadii = {};
        var lanes = {};

        /** 稳定的小偏移：同一对端点、同一类关系总是同一个值，避免每次重排跳动。 */
        function edgeOffset(aId, bId, kind) {
            var s = aId + '|' + bId + '|' + kind;
            var h = 0;
            for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
            return ((Math.abs(h) % 7) - 3) * 2.5;
        }

        /** 简化版边捆绑：角度扇区相同的关系共用同一条中间弧半径。 */
        function bundleRadius(aAng, bAng, kind, base) {
            var bucket = R_TAU / 24;
            var ka = Math.round(normAngle(aAng) / bucket) % 24;
            var kb = Math.round(normAngle(bAng) / bucket) % 24;
            var key = kind + '|' + Math.min(ka, kb) + '|' + Math.max(ka, kb);
            if (bundleRadii[key] == null) bundleRadii[key] = base;
            return bundleRadii[key];
        }

        /** 沿半径 r 从 a1 走到 a2（最短方向），返回 SVG 的 L 段。 */
        function arcSpan(a1, a2) {
            var delta = a2 - a1;
            while (delta > Math.PI) delta -= R_TAU;
            while (delta < -Math.PI) delta += R_TAU;
            return delta;
        }

        function intervalsOverlap(aS, aE, bS, bE) {
            for (var shift = -R_TAU; shift <= R_TAU; shift += R_TAU) {
                if (aS < bE + shift && bS + shift < aE) return true;
            }
            return false;
        }

        /** 同一圈层/同一类关系的弧线分车道：角度区间重叠时才换到下一层。 */
        function laneFor(key, a1, a2) {
            var span = Math.abs(arcSpan(a1, a2));
            var s = normAngle(a1);
            var e = s + span;
            var list = lanes[key] || (lanes[key] = []);
            for (var i = 0; i < list.length; i++) {
                var free = true;
                for (var j = 0; j < list[i].length; j++) {
                    if (intervalsOverlap(s, e, list[i][j][0], list[i][j][1])) { free = false; break; }
                }
                if (free) {
                    list[i].push([s, e]);
                    return i;
                }
            }
            list.push([[s, e]]);
            return list.length - 1;
        }

        function arcD(r, a1, a2, steps) {
            var delta = arcSpan(a1, a2);
            var s = '';
            for (var i = 1; i <= steps; i++) {
                var ang = a1 + delta * (i / steps);
                s += 'L' + r1v(cx + Math.cos(ang) * r) + ' ' + r1v(cy + Math.sin(ang) * r);
            }
            return s;
        }

        function addEdge(aId, bId, kind, types, ris) {
            var a = info[aId];
            var b = info[bId];
            if (!a || !b || aId === bId) return;
            var text = types && types.length ? sortTypes(types).join('·') : '';
            var sameRing = a.depth === b.depth;
            var curved = sameRing && kind !== 'descent';
            var d;
            var ctrl = null;
            var aAng = a.angle;
            var bAng = b.angle;
            var span = Math.abs(a.depth - b.depth);
            var off = edgeOffset(aId, bId, kind);
            var laneKey = kind + '|' + Math.min(a.depth, b.depth) + '|' + Math.max(a.depth, b.depth);
            var lane = Math.min(5, laneFor(laneKey, aAng, bAng));
            var laneGap = 8;
            // 「我」到各地点根的归属线保持原样（用户明确要求）。
            var keepStraight = kind === 'kin' && (aId === rootId || bId === rootId);

            if (keepStraight) {
                d = 'M' + r1v(a.x) + ' ' + r1v(a.y) + 'L' + r1v(b.x) + ' ' + r1v(b.y);
            } else if (kind === 'descent' && !sameRing && a.r != null && b.r != null) {
                // 父子树线：径向出 → 沿中间半径走弧 → 径向进，不再用直线弦穿心。
                var midR = Math.max(24, bundleRadius(aAng, bAng, kind, (a.r + b.r) / 2) + lane * laneGap + off * 0.2);
                var p1x = cx + Math.cos(aAng) * (a.r + a.h / 2 + 6);
                var p1y = cy + Math.sin(aAng) * (a.r + a.h / 2 + 6);
                var p2x = cx + Math.cos(aAng) * midR;
                var p2y = cy + Math.sin(aAng) * midR;
                var p4x = cx + Math.cos(bAng) * (b.r - b.h / 2 - 6);
                var p4y = cy + Math.sin(bAng) * (b.r - b.h / 2 - 6);
                d = 'M' + r1v(p1x) + ' ' + r1v(p1y) +
                    'L' + r1v(p2x) + ' ' + r1v(p2y) +
                    arcD(midR, aAng, bAng, 18) +
                    'L' + r1v(p4x) + ' ' + r1v(p4y);
            } else if (!sameRing && a.r != null && b.r != null) {
                // 跨圈的配偶/旁系边同样绕行，避免横穿圆心。
                var midR2 = Math.max(24, bundleRadius(aAng, bAng, kind, (a.r + b.r) / 2) + lane * laneGap + off * 0.2);
                var q1x = cx + Math.cos(aAng) * a.r;
                var q1y = cy + Math.sin(aAng) * a.r;
                var q2x = cx + Math.cos(aAng) * midR2;
                var q2y = cy + Math.sin(aAng) * midR2;
                var q4x = cx + Math.cos(bAng) * b.r;
                var q4y = cy + Math.sin(bAng) * b.r;
                d = 'M' + r1v(q1x) + ' ' + r1v(q1y) +
                    'L' + r1v(q2x) + ' ' + r1v(q2y) +
                    arcD(midR2, aAng, bAng, 18) +
                    'L' + r1v(q4x) + ' ' + r1v(q4y);
            } else if (curved) {
                // 同圈边：沿该圈外侧的弧走，避免正对时穿过圆心。
                var rArc = Math.max(a.r, b.r) + 18 + lane * laneGap + Math.abs(off) * 0.2;
                var c1x = cx + Math.cos(aAng) * a.r;
                var c1y = cy + Math.sin(aAng) * a.r;
                var c2x = cx + Math.cos(aAng) * rArc;
                var c2y = cy + Math.sin(aAng) * rArc;
                var c4x = cx + Math.cos(bAng) * b.r;
                var c4y = cy + Math.sin(bAng) * b.r;
                d = 'M' + r1v(c1x) + ' ' + r1v(c1y) +
                    'L' + r1v(c2x) + ' ' + r1v(c2y) +
                    arcD(rArc, aAng, bAng, 18) +
                    'L' + r1v(c4x) + ' ' + r1v(c4y);
            } else {
                d = 'M' + r1v(a.x) + ' ' + r1v(a.y) + 'L' + r1v(b.x) + ' ' + r1v(b.y);
            }
            edges.push({
                kind: kind,
                a: aId,
                b: bId,
                ris: (ris || []).slice(),
                title: text || '关系',
                text: text,
                d: d,
                x1: a.x, y1: a.y, x2: b.x, y2: b.y,
                ctrl: ctrl,
                curved: curved,
                far: span >= 3,
                priority: kind === 'descent' ? 0 : (kind === 'spouse' ? 1 : 2)
            });
        }

        // 普通模式画全部关系线。地点分树时夫妻/兄弟姐妹/其他关系线照常画，
        // 只把「连到我」的数据线去掉——连我的线统一由 placeRoots 每地点画一条
        // （该地点辈分最大的根），避免多人各拉一条线到圆心。
        if (!groupByPlace) {
            norm.parents.forEach(function (l) {
                addEdge(l.parentId, l.childId, 'descent',
                    l.displayTypes && l.displayTypes.length ? l.displayTypes : l.parentTypes, l.ris);
            });
        }
        function touchesRoot(a, b) { return groupByPlace && (a === rootId || b === rootId); }
        norm.spouses.forEach(function (l) {
            if (touchesRoot(l.a, l.b)) return;
            addEdge(l.a, l.b, 'spouse', l.types, l.ris);
        });
        norm.siblings.forEach(function (l) {
            if (touchesRoot(l.a, l.b)) return;
            addEdge(l.a, l.b, 'sibling', l.types, l.ris);
        });
        norm.kin.forEach(function (l) {
            if (touchesRoot(l.a, l.b)) return;
            addEdge(l.a, l.b, 'kin', l.types, l.ris);
        });
        // 按地点分树：地点内父子树线 + 每地点一根线连到我 + 推断的配偶线
        if (groupByPlace) {
            // 父子线：用布局按辈分算出的树关系
            Object.keys(placeTreeParent).forEach(function (cid) {
                var pid = placeTreeParent[cid];
                if (!pid || !info[cid] || !info[pid]) return;
                // 同辈（同 gen）不算父子，不画线；只有跨辈才画"根→子→孙"线
                if (info[cid].gen === info[pid].gen) return;
                addEdge(pid, cid, 'descent', [], []);
            });
            // 推断的配偶线（数据里没 spouse 边时补画）
            placeSpouses.forEach(function (pair) {
                var exists = norm.spouses.some(function (l) {
                    return (l.a === pair[0] && l.b === pair[1]) || (l.a === pair[1] && l.b === pair[0]);
                });
                if (!exists) addEdge(pair[0], pair[1], 'spouse', ['配偶'], []);
            });
            // 每个地点辈分最大的男性连一条线到中心的「我」（每地点仅此一条）
            placeRoots.forEach(function (rid) {
                if (rid === rootId) return;
                addEdge(rootId, rid, 'kin', [info[rid].name || '']);
            });
        }

        /* ---------- 7. 关系字：只放在完全无遮挡的位置，宁缺勿叠 ---------- */
        var obstacles = [];
        Object.keys(info).forEach(function (id) {
            var n = info[id];
            obstacles.push({ x: n.x - n.w / 2 - 4, y: n.y - n.h / 2 - 4, w: n.w + 8, h: n.h + 8 });
            if (n.titleText) {
                var tw = textWidth(n.titleText, 10) + 8;
                obstacles.push({ x: n.x - tw / 2, y: n.y + n.h / 2 + 2, w: tw, h: 14 });
            }
        });

        function edgeCandidates(e) {
            var out = [];
            var ts = [0.5, 0.38, 0.62, 0.3, 0.7, 0.46, 0.54];
            var dx = e.x2 - e.x1;
            var dy = e.y2 - e.y1;
            var len = Math.sqrt(dx * dx + dy * dy) || 1;
            var nx = -dy / len;
            var ny = dx / len;
            ts.forEach(function (t) {
                var x, y;
                if (e.ctrl) {
                    var mt = 1 - t;
                    x = mt * mt * e.x1 + 2 * mt * t * e.ctrl.x + t * t * e.x2;
                    y = mt * mt * e.y1 + 2 * mt * t * e.ctrl.y + t * t * e.y2;
                } else {
                    x = e.x1 + dx * t;
                    y = e.y1 + dy * t;
                }
                [0, 14, -14, 24, -24].forEach(function (off) {
                    out.push({ x: x + nx * off, y: y + ny * off, anchor: 'middle' });
                });
            });
            return out;
        }

        var placed = [];
        var labelsOut = [];
        var pending = edges.filter(function (e) { return !!e.text; })
            .sort(function (a, b) {
                if (a.priority !== b.priority) return a.priority - b.priority;
                return textWidth(b.text, LABEL_SIZE) - textWidth(a.text, LABEL_SIZE);
            });

        pending.forEach(function (e) {
            var candidates = edgeCandidates(e);
            for (var i = 0; i < candidates.length; i++) {
                var c = candidates[i];
                var box = labelBox(c, e.text);
                if (box.x < 2 || box.x + box.w > width - 2) continue;
                if (box.y < 2 || box.y + box.h > height - 2) continue;
                if (overlapScore(box, obstacles) > 0) continue;
                if (overlapScore(box, placed) > 0) continue;
                placed.push(box);
                labelsOut.push({
                    text: e.text,
                    ris: e.ris.slice(),
                    x: c.x,
                    y: c.y,
                    anchor: c.anchor,
                    dim: e.priority > 1,
                    box: box
                });
                break;
            }
        });

        var nodes = Object.keys(info).map(function (id) {
            var n = info[id];
            return {
                id: n.id,
                name: n.name,
                nameText: n.nameText,
                title: n.title,
                titleText: n.titleText,
                alias: n.alias,
                gen: n.gen,
                gender: n.gender,
                placeId: n.placeId,
                rank: n.rank,
                isRoot: n.isRoot,
                gen: n.gen,
                unreach: n.unreach,
                order: n.order,
                w: n.w,
                h: n.h,
                boxH: n.h,
                depth: n.depth,
                angle: n.angle,
                r: n.r,
                x: n.x,
                y: n.y
            };
        }).sort(function (a, b) {
            return a.depth - b.depth || a.angle - b.angle || a.order - b.order;
        });

        return {
            width: width,
            height: height,
            center: { x: cx, y: cy },
            rings: rings,
            nodes: nodes,
            edges: edges,
            labels: labelsOut,
            maxDepth: depths.length ? depths[depths.length - 1] : 0,
            boxH: R_NODE_H
        };
    }

    function r1v(v) { return round1(v); }

    var CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
    function chineseNum(n) {
        if (n < 11) return CN_NUM[n] || String(n);
        if (n < 20) return '十' + CN_NUM[n - 10];
        var t = Math.floor(n / 10);
        var o = n % 10;
        return (t < 11 ? CN_NUM[t] : String(t)) + '十' + (o ? CN_NUM[o] : '');
    }

    function clampNum(v, lo, hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    // 自适应缩放：把 content 完整放进 view，并在 view 里居中。
    function fitTransform(contentW, contentH, viewW, viewH, pad, minScale, maxScale) {
        contentW = contentW || 0;
        contentH = contentH || 0;
        viewW = viewW || 0;
        viewH = viewH || 0;
        pad = pad == null ? 32 : pad;
        minScale = minScale == null ? 0.1 : minScale;
        maxScale = maxScale == null ? 4 : maxScale;
        if (contentW <= 0 || contentH <= 0 || viewW <= 0 || viewH <= 0) {
            return { scale: 1, tx: 0, ty: 0 };
        }
        var s = Math.min((viewW - pad * 2) / contentW, (viewH - pad * 2) / contentH);
        s = clampNum(s, minScale, maxScale);
        return {
            scale: s,
            tx: (viewW - contentW * s) / 2,
            ty: (viewH - contentH * s) / 2
        };
    }

    // 以视口内 (px, py) 为锚点缩放：锚点下的图形坐标保持不动。
    function zoomTransform(view, px, py, factor, minScale, maxScale) {
        view = view || {};
        var s0 = view.scale > 0 ? view.scale : 1;
        var tx0 = view.tx || 0;
        var ty0 = view.ty || 0;
        minScale = minScale == null ? 0.1 : minScale;
        maxScale = maxScale == null ? 4 : maxScale;
        var s1 = clampNum(s0 * (factor || 1), minScale, maxScale);
        var ratio = s1 / s0;
        return {
            scale: s1,
            tx: px - (px - tx0) * ratio,
            ty: py - (py - ty0) * ratio
        };
    }

    /* ---------- 关系字候选位置 ---------- */

    function labelBox(c, text) {
        var w = textWidth(text, LABEL_SIZE) + LABEL_PAD * 2;
        var h = LABEL_SIZE + 5;
        var x = c.anchor === 'end' ? c.x - w : (c.anchor === 'middle' ? c.x - w / 2 : c.x);
        return { x: x, y: c.y - LABEL_SIZE, w: w, h: h };
    }

    function overlap(a, b) {
        var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        var h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (w <= 0 || h <= 0) return 0;
        return w * h;
    }

    function overlapScore(box, list) {
        var s = 0;
        for (var i = 0; i < list.length; i++) s += overlap(box, list[i]);
        return s;
    }

    return {
        radial: radial,
        fitTransform: fitTransform,
        zoomTransform: zoomTransform,
        textWidth: textWidth,
        fitText: fitText,
        BOX_H: BOX_H,
        ROW_H: ROW_H,
        LEFT_W: LEFT_W,
        normalize: normalizeRelations
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = GraphLayout;
