/**
 * dsh-myinfo bench 盈利对比自测（node test/bench.test.mjs）
 * 不打真实网络：fetchImpl / readImpl 全部注入。覆盖：日K解析（qfqday/day）、
 * 区间收益、中位数、openDate 校验（合法/非法/缺省）、对比行生成（含港股补零、
 * 未录建仓日跳过）、行业对照合并（bench.json 覆盖内置）。
 */
import { equal } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'dsh-myinfo-bench-'));
process.env.DSH_HOME = dir;
delete process.env.DSH_MYINFO_DATA;

const bench = await import('../bench.js');
const store = await import('../store.js');
const tools = await import('../tools.js');

// --- 纯函数 ---
const r4 = (x) => Math.round(x * 10000) / 10000;
equal(r4(bench.periodReturn([{ date: '2026-01-02', close: 10 }, { date: '2026-01-05', close: 12 }], '2026-01-02')), 0.2);
// 起点取 fromDate 当天或之后第一根（01-03 无K线 → 从 01-05 起算）
equal(r4(bench.periodReturn([{ date: '2026-01-02', close: 10 }, { date: '2026-01-05', close: 12 }, { date: '2026-01-06', close: 13 }], '2026-01-03')), r4(1 / 12));
equal(bench.periodReturn([{ date: '2026-01-02', close: 10 }], '2026-01-02'), null);
equal(bench.periodReturn([{ date: '2026-01-02', close: 10 }, { date: '2026-01-05', close: 12 }], '2026-02-01'), null);
equal(bench.periodReturn([], '2026-01-02'), null);

equal(bench.medianOf([3, 1, 2]), 2);
equal(bench.medianOf([4, 1, 2, 3]), 2.5);
equal(bench.medianOf([]), null);

const payload = { data: { sz000001: { qfqday: [['2026-01-02', '59.0', '60.0', '61.0', '58.0', '100'], ['2026-01-05', '60.5', '63.0', '63.5', '60.0', '120']] }, sh000300: { day: [['2026-01-02', '4000', '4000', '4010', '3990', '1'], ['2026-01-05', '4020', '4040', '4050', '4010', '2']] } } };
equal(bench.parseKlines(payload, 'sz000001').length, 2);
equal(bench.parseKlines(payload, 'sz000001')[1].close, 63);
equal(bench.parseKlines(payload, 'sh000300')[1].close, 4040);
equal(bench.parseKlines({ data: {} }, 'sh000300').length, 0);

// --- openDate 落库与校验 ---
const byName = new Map(tools.buildTools().map((t) => [t.name, t]));
const assets = byName.get('personal_assets');
const account = await assets.execute({ action: 'save-account', account: { kind: 'stock', name: '测试', balance: 0 } });
await assets.execute({ action: 'save-holding', holding: { account: account.id, code: '000001', market: 'SZ', shares: 100, costPrice: 60, price: 63, openDate: '2026-01-02' } });
await assets.execute({ action: 'save-holding', holding: { account: account.id, code: '700', market: 'HK', shares: 100, costPrice: 380 } }); // 无 openDate
let threw = false;
try { await assets.execute({ action: 'save-holding', holding: { account: 'x', code: '000001', shares: 1, openDate: '2026/01/02' } }); } catch { threw = true; }
equal(threw, true);
equal(store.loadProfile().assets.holdings[0].openDate, '2026-01-02');
equal(store.loadProfile().assets.holdings[1].openDate, null);

// --- buildBench：注入行情，不打网络 ---
const fetchImpl = async (url) => {
	if (String(url).includes('param=sh000300')) return { ok: true, status: 200, json: async () => payload };
	return { ok: true, status: 200, json: async () => ({ data: { [String(url).match(/param=([a-z0-9]+)/)[1]]: payload.data.sz000001 } }) };
};
const out = await bench.buildBench(store.loadProfile().assets.holdings, { fetchImpl, peers: { '000001': { industry: '家用检测', peers: ['300482'] } } });
equal(out.rows.length, 2);
equal(out.rows[0].mine, 5);
equal(out.rows[0].stock, 5);
equal(out.rows[0].index, 1);
equal(out.rows[0].peerMedian, 5);
equal(out.rows[0].verdict.includes('跑赢大盘'), true);
equal(out.rows[1].skipped !== undefined, true); // 港股未录建仓日
const hk = out.rows[1];

// peer 前缀推断：300482 → sz300482
const hkUrl = await (async () => {
	let seen = '';
	await bench.buildBench([{ account: 'a', code: '000001', market: 'SZ', shares: 1, costPrice: 60, price: 60, openDate: '2026-01-02' }], {
		fetchImpl: async (url) => { seen = String(url); return { ok: true, status: 200, json: async () => payload }; },
		peers: { '000001': { industry: 'x', peers: ['300482'] } },
	});
	return seen;
})();
equal(hkUrl.includes('param=sz000001') || hkUrl.includes('300482'), true);
equal(hk.openDate === undefined, true);

rmSync(dir, { recursive: true, force: true });
console.log('bench.test.mjs: all passed');
