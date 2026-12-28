import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { installPanelWeb, PANEL_ROUTE, PROFILE_ROUTE } from '../panel.js';
import { buildTools } from '../tools.js';

const root = mkdtempSync(join(tmpdir(), 'myinfo-actions-'));
process.env.DSH_MYINFO_DATA = join(root, 'data.json');
const routes = new Map();
const tools = new Map(buildTools().map(({ name, execute }) => [name, execute]));
const ctx = {
	inject: (_, run) => run(ctx),
	effect: (run) => run(),
	webServer: { register: (route) => routes.set(route.path, route.handler) },
};
installPanelWeb(ctx, null);

async function request(body, path = PANEL_ROUTE, host = 'localhost') {
	const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
	req.method = body ? 'POST' : 'GET';
	req.socket = { remoteAddress: '127.0.0.1' };
	req.headers = { host, 'content-type': 'application/json' };
	let status, data;
	await routes.get(path)(req, { writeHead: (code) => { status = code; }, end: (json) => { data = JSON.parse(json); } });
	assert.equal(status, host === 'localhost' ? 200 : 403);
	return data.value;
}

try {
	await request(null, PROFILE_ROUTE, 'invalid.example');
	await request({ action: 'identity-patch', patch: { name: 'demo' } });
	assert.equal((await tools.get('personal_identity')({ action: 'get' })).identity.name, 'demo');
	for (const [kind, section, entry] of [
		['career', 'career', { company: 'A', title: 'B', startDate: '2025' }],
		['relation', 'relations', { name: 'A', relation: 'B' }],
		['reflection', 'reflections', { date: '2026-01-01', content: 'A' }],
		['matter', 'matters', { title: 'B', stages: [{ label: 'first' }] }],
		['account', 'assets', { kind: 'bank', name: 'A', balance: 100 }],
		['holding', 'assets', { account: 'A', code: 'XYZ', shares: 10 }],
	]) {
		const run = tools.get('personal_' + section);
		const { id } = await request({ action: kind + '-save', entry });
		const result = await run(section === 'assets' ? { action: 'save-' + kind, id, [kind]: entry } : { action: 'update', id, entry });
		assert.equal(result.action, 'update');
		assert.deepEqual(result.profile, await request());
		if (kind === 'matter') {
			await request({ action: 'matter-stage', id, stage: 'fir' });
			assert.equal((await run({ action: 'get', id })).matters[0].pendingStages, 0);
			await run({ action: 'stage', stage: 'fir', id, done: false });
			assert.equal((await request()).matters[0].pendingStages, 1);
		}
		await request({ action: kind + '-delete', id });
		const view = await request();
		assert.deepEqual(section === 'assets' ? view.assets[kind + 's'] : view[section], []);
	}
	await tools.get('personal_profile')({ action: 'upsert-section', title: 'A', content: 'B' });
	assert.deepEqual(await request(null, PROFILE_ROUTE), (await request()).profile);
	console.log('Shared panel and agent actions OK');
} finally {
	rmSync(root, { recursive: true, force: true });
}
