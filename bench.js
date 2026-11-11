/**
 * dsh-myinfo — 盈利对比（bench）：每只持仓与大盘/同行业对照股的区间收益比较。
 *
 * 数据源：腾讯日 K 免费接口（web.ifzq.gtimg.cn，前复权），一次拉 520 根足够覆盖两年。
 * 区间 = 持仓的 openDate（建仓日）→ 最新收盘；未录 openDate 的持仓跳过并提示。
 * 同行业对照表：内置常见票的默认映射，可用数据目录下 bench.json 覆盖/扩展：
 *   { "000001": { "industry": "示例行业", "peers": ["600000", "601166"] } }
 * 纯函数（parseKlines / periodReturn / medianOf）可单测；网络经 fetchImpl 注入。
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { dataFile } from './store.js';
import { quotePrefixOf, inferPrefixByCode } from './tools.js';

/** 基准指数：沪深300。 */
export const BENCH_INDEX = 'sh000300';

/** 内置同行业对照（v1：覆盖当前持仓常见票；其余票配了 bench.json 也能对比）。 */
export const DEFAULT_PEERS = {
	'000001': { industry: '家用检测/IVD', peers: ['300482', '002030', '300639', '603658'] },
	
	
};

/** 日 K 请求地址。 */
export function klineUrl(symbol, count = 520) {
	return `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},day,,,${count},qfq`;
}

/** 从接口 JSON 里取 [{date, close}]（升序）；不复权字段是 day，前复权是 qfqday。 */
export function parseKlines(payload, symbol) {
	const node = payload?.data?.[symbol];
	const rows = Array.isArray(node?.qfqday) ? node.qfqday : (Array.isArray(node?.day) ? node.day : []);
	const klines = [];
	for (const row of rows) {
		const date = String(row?.[0] ?? '');
		const close = Number(row?.[2]);
		if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(close) && close > 0) {
			klines.push({ date, close });
		}
	}
	return klines;
}

/** fromDate（含）当天或之后第一根收盘价 → 最后一根收盘价的区间收益；数据不足返回 null。 */
export function periodReturn(klines, fromDate) {
	if (!Array.isArray(klines) || klines.length < 2 || !/^\d{4}-\d{2}-\d{2}$/.test(String(fromDate ?? ''))) return null;
	const start = klines.find((k) => k.date >= fromDate);
	if (start === undefined) return null;
	const last = klines[klines.length - 1];
	return last.close / start.close - 1;
}

/** 中位数（输入空数组返回 null）。 */
export function medianOf(values) {
	const list = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
	if (list.length === 0) return null;
	const mid = Math.floor(list.length / 2);
	return list.length % 2 === 1 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

/** A 股 6 位代码 → 腾讯 symbol（与 refresh-prices 同一套前缀规则，含港股补零）。 */
function symbolOf(holding) {
	const prefix = quotePrefixOf(holding.market) || inferPrefixByCode(holding.code);
	if (prefix === '') return null;
	const body = prefix === 'hk' ? String(holding.code).replace(/\D/g, '').padStart(5, '0') : String(holding.code).trim();
	return prefix + body.toLowerCase();
}

/** 数据目录下的 bench.json（覆盖/扩展内置对照表）；读不到返回空对象。 */
export async function loadPeerOverrides(readImpl) {
	try {
		const raw = await (readImpl ?? readFile)(join(dirname(dataFile()), 'bench.json'), 'utf8');
		const parsed = JSON.parse(raw);
		return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

async function fetchKlines(symbol, fetchImpl) {
	try {
		const response = await (fetchImpl ?? fetch)(klineUrl(symbol));
		if (!response.ok) return [];
		return parseKlines(await response.json(), symbol);
	} catch {
		return [];
	}
}

const pct = (fraction) => (fraction === null || fraction === undefined ? null : Math.round(fraction * 10000) / 100);

/**
 * 生成对比表。rows 每行：{code, name, openDate, mine, stock, index, peerMedian, peerBest,
 * peerWorst, peers:[{code,ret}], industry, verdict, skipped}（百分比，ret 为百分数）。
 */
export async function buildBench(holdings, options = {}) {
	const overrides = options.peers ?? await loadPeerOverrides(options.readImpl);
	const peerMap = { ...DEFAULT_PEERS, ...overrides };
	const rows = [];
	const klineCache = new Map();
	const klineOf = async (symbol) => {
		if (!klineCache.has(symbol)) klineCache.set(symbol, await fetchKlines(symbol, options.fetchImpl));
		return klineCache.get(symbol);
	};
	const indexK = await klineOf(BENCH_INDEX);
	for (const holding of holdings) {
		const symbol = symbolOf(holding);
		if (symbol === null) {
			rows.push({ code: holding.code, name: holding.name ?? '', skipped: '无法识别市场（补 market 字段）' });
			continue;
		}
		if (typeof holding.openDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(holding.openDate)) {
			rows.push({ code: holding.code, name: holding.name ?? '', skipped: '未录建仓日 openDate（save-holding 传 openDate 后可对比）' });
			continue;
		}
		const config = peerMap[String(holding.code).trim()] ?? {};
		const peers = Array.isArray(config.peers) ? config.peers.filter((x) => /^\w+$/.test(String(x))) : [];
		const [stockK, ...peerKs] = await Promise.all([
			klineOf(symbol),
			...peers.map(async (peerCode) => ({ code: peerCode, klines: await klineOf(peerCode.length === 6 ? (peerCode.startsWith('6') || peerCode.startsWith('5') ? 'sh' : 'sz') + peerCode : peerCode) })),
		]);
		const stock = pct(periodReturn(stockK, holding.openDate));
		const index = pct(periodReturn(indexK, holding.openDate));
		const mine = (holding.price !== null && holding.price !== undefined
			&& holding.costPrice !== null && holding.costPrice !== undefined && holding.costPrice > 0)
			? pct(holding.price / holding.costPrice - 1) : null;
		const peerRets = peerKs
			.map((p) => ({ code: p.code, ret: pct(periodReturn(p.klines, holding.openDate)) }))
			.filter((p) => p.ret !== null);
		const rets = peerRets.map((p) => p.ret);
		const peerMedian = medianOf(rets);
		const basis = mine ?? stock;
		let verdict = null;
		if (basis !== null) {
			const vsIndex = index === null ? null : basis - index;
			const vsPeer = peerMedian === null ? null : basis - peerMedian;
			verdict = `${vsIndex === null ? '大盘：—' : (vsIndex >= 0 ? '跑赢大盘' : '跑输大盘')}`
				+ `${vsPeer === null ? '' : '，' + (vsPeer >= 0 ? '跑赢行业中位' : '跑输行业中位')}`;
		}
		rows.push({
			code: holding.code,
			name: holding.name ?? '',
			openDate: holding.openDate,
			industry: config.industry ?? '（未配置，bench.json 可加）',
			mine, stock, index,
			peerMedian: peerMedian === null ? null : Math.round(peerMedian * 100) / 100,
			peerBest: rets.length > 0 ? Math.max(...rets) : null,
			peerWorst: rets.length > 0 ? Math.min(...rets) : null,
			peers: peerRets,
			verdict,
		});
	}
	return { action: 'bench', index: BENCH_INDEX, generatedAt: new Date().toISOString(), rows };
}
