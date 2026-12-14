// GraphLayout 通用工具函数测试。
// 旧世代布局 layout() 已被 radial() 完全替代并移除，布局相关断言见 graphradial.test.js。
var path = require('path');
var GraphLayout = require(path.join(__dirname, '..', 'public', 'engines', 'graphlayout.js'));

var pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass++; } else { fail++; console.log('FAIL: ' + msg); } }
function rel(from, to, type) { return { from: from, to: to, type: type }; }

/* 1) 关系字宽度估算与截断 */
ok(GraphLayout.textWidth('爷爷', 11) > GraphLayout.textWidth('ab', 11), '中文按整字宽估算，应宽于等长英文');
var longTitle = '父亲的哥哥的儿子的妻子的母亲';
var cut = GraphLayout.fitText(longTitle, 11, 60);
ok(cut.length < longTitle.length && /…$/.test(cut), '过长的称谓应截断并加省略号');

/* 2) 关系归一化：正反/重复关系只留一条，正写优先 */
var norm1 = GraphLayout.normalize([
    rel('dad', 'kid', '父亲'),
    rel('kid', 'dad', '儿子')
], { dad: {}, kid: {} });
ok(norm1.parents.length === 1, '正反父子关系归一化后只剩一条父母链接（实际 ' + norm1.parents.length + '）');
if (norm1.parents.length) {
    ok(norm1.parents[0].parentId === 'dad' && norm1.parents[0].childId === 'kid',
        '归一化后的父母链接方向统一为「父辈 → 子女」');
    ok(norm1.parents[0].ris.length === 2, '两个原始关系索引都保留，悬停高亮不丢线');
    ok(norm1.parents[0].displayTypes.join('·') === '父亲',
        '正写「父亲」优先，不出现「父亲·儿子」');
}

console.log('pass=' + pass + ' fail=' + fail);
