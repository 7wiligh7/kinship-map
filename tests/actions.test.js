// Vue 工作区接线检查：
// 1) index.html / Vue 模板里不得出现内联 handler（onclick= 等）
// 2) index.html 引用的脚本都存在，且加载 Vue 入口
// 3) 工作区组件/引擎文件齐备，旧 public/legacy/app.js 已移除
// 4) 模板使用 Vue 事件绑定（@click / @input），不再依赖 data-act 全局分发
var fs = require('fs');
var path = require('path');
var root = path.join(__dirname, '..');

var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
var pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + msg); } }

function walk(dir, out) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (d) {
        var p = path.join(dir, d.name);
        if (d.isDirectory()) walk(p, out);
        else if (/\.(vue|js)$/.test(d.name)) out.push(p);
    });
    return out;
}

var files = walk(path.join(root, 'web', 'src'), []);
var sources = files.map(function (p) { return { path: p, src: fs.readFileSync(p, 'utf8') }; });

// 1) 内联 handler 清零（Vue 用 @click / v-on:click，不会命中）
var inlineRe = /\son(click|change|input|keydown|keyup|submit|mouseover)\s*=/g;
var found = [];
var m;
while ((m = inlineRe.exec(html))) found.push('index.html: ' + m[0]);
sources.forEach(function (f) {
    var re = new RegExp(inlineRe.source, 'g');
    var mm;
    while ((mm = re.exec(f.src))) found.push(path.basename(f.path) + ': ' + mm[0]);
});
ok(found.length === 0, '残留内联 handler: ' + found.join(' ; '));

// 2) 脚本存在 + Vue 入口
var srcRe = /<script[^>]*src="([^"?]+)/g;
while ((m = srcRe.exec(html))) {
    var rel = m[1];
    if (rel.indexOf('/legacy/') === 0) rel = 'public/legacy/' + rel.slice('/legacy/'.length);
    else if (rel.charAt(0) === '/') rel = rel.slice(1);
    ok(fs.existsSync(path.join(root, rel)), '脚本不存在: ' + m[1]);
}
ok(/type="module"[^>]*\/web\/src\/main\.js/.test(html), 'index.html 应加载 Vue 入口');
ok(!/legacy\/app\.js/.test(html), 'index.html 不应再加载旧 app.js');
ok(!fs.existsSync(path.join(root, 'public', 'legacy', 'app.js')), '旧 app.js 应已删除');

// 3) 工作区文件齐备
[
    'web/src/App.vue',
    'web/src/workspace/Workspace.vue',
    'web/src/workspace/store.js',
    'web/src/workspace/map.js',
    'web/src/workspace/graph.js',
    'web/src/components/Sidebar.vue',
    'web/src/components/PlaceDialog.vue',
    'web/src/components/RelationDialog.vue',
    'web/src/components/InfoCard.vue',
    'web/src/components/GraphPanel.vue',
    'web/src/components/SearchPanel.vue',
    'web/src/components/PlaceSearch.vue',
    'web/src/components/KeySettings.vue',
    'web/src/components/OfflineDialog.vue',
    'web/src/components/ShareDialog.vue',
    'public/legacy/engine.js',
    'public/legacy/geo.js',
    'public/legacy/places.js',
    'public/legacy/kinship.js',
    'public/legacy/graphlayout.js',
].forEach(function (rel) {
    ok(fs.existsSync(path.join(root, rel)), '缺少文件 ' + rel);
});

// 4) 事件绑定与关键入口
var workspace = sources.filter(function (f) { return /Workspace\.vue$/.test(f.path); })[0];
ok(!!workspace && /@click/.test(workspace.src), '工作区应使用 Vue @click 事件绑定');
ok(!!workspace && /onMounted/.test(workspace.src) && /initMap/.test(workspace.src), '工作区应在 onMounted 初始化地图');
var app = sources.filter(function (f) { return /App\.vue$/.test(f.path); })[0];
ok(!!app && /openArchive/.test(app.src), 'App.vue 应通过 store.openArchive 进入档案');
ok(!!app && /<Workspace/.test(app.src), 'App.vue 应挂载 Workspace 组件');

// 5) 关系表单跨地点选人
var rel = sources.filter(function (f) { return /RelationDialog\.vue$/.test(f.path); })[0];
ok(!!rel && /extraPlaces/.test(rel.src), '关系选人应支持追加外部地点');
ok(!!rel && /basePlaceId/.test(rel.src), '关系选人默认只取当前地点的人物');

console.log('pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);