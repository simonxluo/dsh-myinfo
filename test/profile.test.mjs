/**
 * dsh-myinfo 画像（profile）自测（node test/profile.test.mjs）
 * 用临时 DSH_HOME，不触碰真实档案。覆盖：缺 profile 键兜底、upsert-section
 * 按标题新增/整体更新、delete-section、add-history 与倒序视图、读路径畸形
 * 收敛、不破坏旧键、损坏防护（mutate 拒绝覆盖坏 JSON）、渲染与客户端锚点。
 */
import { equal, rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'dsh-myinfo-profile-'));
process.env.DSH_HOME = dir;
delete process.env.DSH_MYINFO_DATA;

const tools = await import('../tools.js');
const byName = new Map(tools.buildTools().map((t) => [t.name, t]));
const profile = byName.get('personal_profile');
if (profile === undefined) throw new Error('personal_profile tool missing');
const identity = byName.get('personal_identity');
const dataPath = join(dir, 'integrations', 'dsh-myinfo', 'data.json');

// --- 前置：一份没有 profile 键的「旧版本」档案 ---
await identity.execute({ action: 'patch', patch: { name: '测试', residence: '某市' } });
await byName.get('personal_career').execute({ action: 'add', entry: { company: 'Acme', title: '工程师', startDate: '2024-01' } });
const doc = JSON.parse(readFileSync(dataPath, 'utf8'));
delete doc.profile; // 模拟旧版本写入的数据文件
writeFileSync(dataPath, JSON.stringify(doc, null, '\t') + '\n');

// --- 缺字段兜底：get 正常返回空白画像，其余键不受影响 ---
const view1 = await profile.execute({ action: 'get' });
equal(Array.isArray(view1.profile.sections), true, 'sections 兜底为数组');
equal(view1.profile.history.length, 0, 'history 兜底为空数组');
equal(view1.identity.name, '测试', 'identity 原样保留');

// --- upsert-section：新增 → s1；同标题整体更新（不重复） ---
const add1 = await profile.execute({ action: 'upsert-section', title: '性格', content: '聪明，模式迁移快。' });
equal(add1.action, 'add');
equal(add1.id, 's1', 'section id 前缀 s');
const upd1 = await profile.execute({ action: 'upsert-section', title: '性格', content: '聪明；诚实回路是底色。' });
equal(upd1.action, 'update', '同标题命中已有维度');
equal(upd1.id, 's1');
const view2 = await profile.execute({ action: 'get' });
equal(view2.profile.sections.length, 1, '更新不产生重复 section');
equal(view2.profile.sections[0].content.includes('诚实回路'), true, 'content 被整体替换');

// --- 多维度顺序保持（磁盘顺序 = 录入顺序） ---
await profile.execute({ action: 'upsert-section', title: '情绪模式', content: '顿悟-低谷摆动。' });
await profile.execute({ action: 'upsert-section', title: '红线（对小罗）', content: '不擅改 preset；改则全文送审。' });
const view3 = await profile.execute({ action: 'get' });
equal(view3.profile.sections.map((x) => x.title).join('|'), '性格|情绪模式|红线（对小罗）', 'sections 顺序保持');

// --- add-history：追加 + 视图按日期倒序 ---
await profile.execute({ action: 'add-history', date: '2026-11-10', note: '草稿。' });
await profile.execute({ action: 'add-history', date: '2026-11-12', note: 'v1：初版入档。' });
const view4 = await profile.execute({ action: 'get' });
equal(view4.profile.history.length, 2);
equal(view4.profile.history[0].date, '2026-11-12', 'history 视图按日期倒序');

// --- delete-section ---
const del1 = await profile.execute({ action: 'delete-section', id: 's2' });
equal(del1.action, 'delete');
await rejects(() => profile.execute({ action: 'delete-section', id: 's2' }), /不存在/);
await rejects(() => profile.execute({ action: 'delete-section', id: '坏 id!' }), /id 非法/);

// --- 校验：空标题 / 非法日期 / 空 note / 未知 action ---
await rejects(() => profile.execute({ action: 'upsert-section', title: '  ', content: 'x' }), /不能为空/);
await rejects(() => profile.execute({ action: 'add-history', date: '2026/11/12', note: 'x' }), /YYYY-MM-DD/);
await rejects(() => profile.execute({ action: 'add-history', date: '2026-11-12', note: '' }), /不能为空/);
await rejects(() => profile.execute({ action: 'nope' }), /action 需是/);

// --- 不破坏旧键：画像写入落盘后，其余档案原样 ---
const after = JSON.parse(readFileSync(dataPath, 'utf8'));
equal(after.identity.name, '测试');
equal(after.career.length, 1);
equal(typeof after.assets, 'object');
equal(Array.isArray(after.assets.accounts), true);
equal(after.meta.idSeq.s >= 2, true, 'section id 水位线落盘（防删后复用）');
equal(after.profile.sections.length, 2, '落盘的 profile.sections 与视图一致');
if (readFileSync(dataPath, 'utf8').includes('\n  "profile"')) throw new Error('落盘缩进应保持 TAB（与现状一致）');

// --- 读路径兜底：手改的畸形 sections/history 元素被收敛，合法项保留 ---
after.profile = {
	sections: [{ id: 's9', title: '手改', content: 'ok' }, 'junk', { no: 'id' }, { id: 's10' }],
	history: [{ date: '2026-01-01', note: 'n' }, 42, { date: '', note: 'x' }],
};
writeFileSync(dataPath, JSON.stringify(after, null, '\t') + '\n');
const dirty = await profile.execute({ action: 'get' });
equal(dirty.profile.sections.length, 1, '无 title/content 的 section 被丢弃');
equal(dirty.profile.sections[0].id, 's9');
equal(dirty.profile.history.length, 1, '空 date 的 history 条目被丢弃');

// --- 损坏防护：JSON 解析失败时读路径降级、写路径拒绝且不覆盖 ---
const corrupt = '{ not json';
writeFileSync(dataPath, corrupt);
const lenient = await profile.execute({ action: 'get' });
equal(lenient.profile.sections.length, 0, '读路径降级为空档案（lenient）');
await rejects(
	() => identity.execute({ action: 'patch', patch: { name: '覆盖' } }),
	/损坏|读取失败/,
	'mutate 走 strict：坏 JSON 上拒绝写入',
);
equal(readFileSync(dataPath, 'utf8'), corrupt, '损坏文件原字节未被覆盖');

// --- id 水位线：删除最大 id 的 section 后不复用 ---
writeFileSync(dataPath, JSON.stringify(after, null, '\t') + '\n');
const sNext = await profile.execute({ action: 'upsert-section', title: '维度', content: 'x' });
const seqOf = (id) => Number(/^s(\d+)$/.exec(id)?.[1] ?? 0);
equal(seqOf(sNext.id) > 9, true, `新 section id 应大于 s9，实际 ${sNext.id}`);

// --- 渲染：get 输出包含画像标题、维度与更新记录 ---
const rendered = (await profile.output.render)({}, await profile.execute({ action: 'get' }));
equal(rendered[0].type, 'text');
if (!rendered[0].text.includes('### 画像')) throw new Error('render 应含画像标题');
if (!rendered[0].text.includes('手改')) throw new Error('render 应含维度内容');
const renderedAdd = (await profile.output.render)({}, await profile.execute({ action: 'upsert-section', title: '维度', content: 'y' }));
if (!renderedAdd[0].text.includes('### 画像')) throw new Error('包装输出（{id,action,profile}）也应解包渲染');

// --- 其余工具的渲染解包回归：完整视图现在自带 profile 键，旧解包判据必须已修正 ---
const idRender = (await identity.output.render)({}, await identity.execute({ action: 'get' }));
if (!idRender[0].text.includes('测试')) throw new Error('personal_identity get 渲染应解出完整视图（而非画像子对象）');
const careerRender = (await byName.get('personal_career').output.render)({}, await byName.get('personal_career').execute({ action: 'list' }));
if (!careerRender[0].text.includes('Acme')) throw new Error('personal_career list 渲染应解出完整视图');

// --- 面板与客户端回归锚点 ---
const hostSrc = readFileSync(new URL('../panel.js', import.meta.url), 'utf8');
if (!hostSrc.includes("/_dsh/dsh-myinfo/profile")) throw new Error('panel 应挂载 /_dsh/dsh-myinfo/profile');
if (!hostSrc.includes('dsh-myinfo profile is localhost-only')) throw new Error('profile 路由应有 localhost 校验');
// 5 个路由（attach/bench/quotes/profile/panel）都必须过 Host 头校验——
// bench 原先只查 remoteAddress，可被 DNS rebinding 域名读到对比数据。
const hostChecks = hostSrc.split('hostVerdict(request.headers.host)').length - 1;
equal(hostChecks, 5, `全部 HTTP 路由都应校验 Host 头，实际 ${hostChecks}`);
const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
if (!clientSrc.includes('"tab.profile"')) throw new Error('profile tab locale missing');
if (!clientSrc.includes('function ProfileTab')) throw new Error('ProfileTab missing');
if (!clientSrc.includes('dsh-myinfo/profile')) throw new Error('client 应拉取 profile 路由');
if (!clientSrc.includes('"f.reflectionContent"')) throw new Error('f.reflectionContent 补键 missing');

rmSync(dir, { recursive: true, force: true });
console.log('PROFILE TESTS PASSED');
