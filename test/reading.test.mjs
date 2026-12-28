import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTools } from '../tools.js';
import { identityPatch, matterEntry, careerEntry, holdingEntry, accountEntry, attachmentEntry } from '../store.js';

const dir = mkdtempSync(join(tmpdir(), 'myinfo-reading-'));
process.env.DSH_MYINFO_DATA = join(dir, 'test.json');
const tools = new Map(buildTools().map((tool) => [tool.name.slice('personal_'.length), tool]));
const run = (kind, args) => tools.get(kind).execute(args);
const render = (kind, value) => tools.get(kind).output.render({}, value)[0].text;
const notes = '第一段\r\n\r\n第二段\r末段';
const normal = '第一段\n\n第二段\n末段';
const content = normal + '\n' + '写作手记。'.repeat(115) + '🎬终点';
try {
	const entries = {
		career: { company: 'A', title: '剪辑', startDate: '2026', salary: { notes }, content },
		relations: { name: '甲', relation: '合作者', notes: content },
		reflections: { date: '2026-01-02', title: '回顾', content },
		matters: { title: '制作短片', status: 'open', content, notes, stages: [{label: '录制', done: false}] },
	};
	assert.equal(identityPatch({notes}).notes, normal);
	assert.equal(careerEntry(entries.career).salary.notes, normal);
	assert.equal(matterEntry(entries.matters).notes, normal);
	assert.equal(accountEntry({kind:'bank',name:'A',balance:0,notes}).notes, normal);
	assert.equal(holdingEntry({account:'a1',code:'X',shares:1,notes}).notes, normal);
	assert.equal(attachmentEntry({name:'a',size:10,mime:'image/png',file:'a.png',note:notes}).note, normal);
	assert.throws(() => identityPatch({notes: 15}));
	assert.throws(() => identityPatch({notes:'段'.repeat(2001)}));
	assert.equal(identityPatch({name:'a\nb'}).name, 'ab');
	await run('identity', {action:'patch',patch:{notes:'unrelated'}});
	for (const [domain, entry] of Object.entries(entries)) {
		const {id} = await run(domain, {action:'add',entry});
		const list = await run(domain, {action:'list'});
		assert.ok(render(domain, list).includes(normal));
		assert.ok(render(domain, list).includes('get 读取全文，id '+id));
		const detail = await run(domain, {action:'get',id});
		assert.deepEqual(Object.keys(detail), ['detail',domain]);
		assert.equal(detail[domain].length, 1);
		assert.ok(render(domain, detail).includes(content));
		assert.ok(!JSON.stringify(detail).includes('unrelated'));
		await assert.rejects(() => run(domain, {action:'get'}));
		await assert.rejects(() => run(domain, {action:'get',id:'missing'}));
	}
	const portrait = await run('profile', {action:'upsert-section',title:'叙事偏好',content});
	await run('profile', {action:'add-history',date:'2026-02-01',note:'unrelated'});
	const before = readFileSync(process.env.DSH_MYINFO_DATA);
	assert.equal((await run('context', {})).openMatters[0].nextStage.label, '录制');
	assert.equal((await run('search', {query:'叙事偏好'})).total, 0);
	const hits = await run('search', {categories:['profile'],query:'叙事偏好 终点'});
	assert.equal(hits.total, 1);
	assert.equal(hits.results[0].id, portrait.id);
	assert.ok(hits.results[0].snippet.includes('终点'));
	assert.ok(!JSON.stringify(hits).includes(content));
	const only = await run('profile', {action:'get', id:portrait.id});
	assert.ok(render('profile', only).includes(content));
	assert.ok(!JSON.stringify(only).includes('unrelated'));
	await assert.rejects(() => run('profile', {action:'get',id:''}));
	assert.deepEqual(readFileSync(process.env.DSH_MYINFO_DATA), before);
	console.log('READING TESTS PASSED');
} finally {
	rmSync(dir, { recursive: true, force: true });
}
