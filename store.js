/**
 * dsh-myinfo — 数据层：个人档案的加载、校验、原子落盘与汇总视图。
 *
 * 数据文件：$DSH_HOME/integrations/dsh-myinfo/data.json（0600，
 * 与 dsh-ssh-manager 的凭据存储同一本地明文约定）。所有写入都走
 * mutate()：加载 → 变更 → 原子替换保存。
 *
 * 顶层结构：
 *   identity    名称/性别/生日/出生地/归属地/现居地/联系方式
 *   career[]    工作经历（公司、职位、时间、内容、薪资）
 *   relations[] 周围的人（姓名、与我的关系、分组、联系方式、备注）
 *   reflections[] 人生感悟（按日期归档，标题/正文/标签）
 *   profile     画像（agent 对用户的长期理解）：sections[] 维度卡片 +
 *               history[] 更新记录（date + note）
 *   assets      accounts[]（银行卡/支付宝/微信/股票账户余额）
 *               holdings[]（股票持仓：同花顺等账户的代码/股数/成本/现价）
 */
import { chmodSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { nextId } from './ids.js';

/** 面向调用方的业务错误（工具与面板 API 都以 message 呈现）。 */
export class StoreError extends Error {
	constructor(message) {
		super(message);
		this.name = 'StoreError';
	}
}

/** 可配置的数据文件位置（插件 Config.dataFile，volatile 热更新）。 */
let configuredDataFile = '';
export function setDataFile(path) {
	configuredDataFile = typeof path === 'string' && path.trim() !== '' ? path.trim() : '';
}
export function dataFile() {
	const home = process.env.DSH_HOME ?? join(homedir(), '.dsh');
	return process.env.DSH_MYINFO_DATA || configuredDataFile || join(home, 'integrations', 'dsh-myinfo', 'data.json');
}

// ---------------------------------------------------------------------------
// 基础形状与加载/保存
// ---------------------------------------------------------------------------

export function emptyIdentity() {
	return {
		name: '', gender: '', birthDate: '', birthplace: '', origin: '', residence: '',
		phone: '', email: '', notes: '',
	};
}

export function emptyProfile() {
	return {
		version: 1,
		identity: emptyIdentity(),
		career: [],
		relations: [],
		reflections: [],
		matters: [],
		attachments: [],
		profile: { sections: [], history: [] },
		assets: { accounts: [], holdings: [] },
		meta: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), idSeq: {} },
	};
}

const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const rows = (list, check) => Array.isArray(list) && list.every((x) => record(x) && check(x));
const strings = (list) => Array.isArray(list) && list.every((x) => typeof x === 'string');
const price = (value) => value === null || Number.isFinite(value);

// Validate the file as a whole. Never filter out records or rewrite field types on read.
function checkProfile(doc) {
	const seq = doc?.meta?.idSeq;
	if (doc?.version !== 1 || !record(doc.identity) || !record(doc.profile) || !record(doc.assets)
		|| !IDENTITY_KEYS.every((key) => typeof doc.identity[key] === 'string')
		|| !record(seq) || !Object.values(seq).every((n) => Number.isSafeInteger(n) && n >= 0)
		|| typeof doc.meta.createdAt !== 'string' || typeof doc.meta.updatedAt !== 'string') {
		throw new StoreError('data.json 版本或结构不匹配，请检查档案文件');
	}
	function entries(list, prefix, check) {
		const ids = new Set();
		return rows(list, (x) => {
			if (typeof x.id !== 'string' || x.id[0] !== prefix || !/^[1-9]\d*$/.test(x.id.slice(1))
				|| !(Number(x.id.slice(1)) <= seq[prefix]) || ids.has(x.id)) return false;
			ids.add(x.id);
			return check(x);
		});
	}
	if (!entries(doc.career, 'c', (x) => record(x.salary) && price(x.salary.amount))
		|| !entries(doc.relations, 'r', (x) => strings(x.tags))
		|| !entries(doc.reflections, 'f', (x) => strings(x.tags))
		|| !entries(doc.matters, 'm', (x) => strings(x.tags) && strings(x.subjects)
			&& rows(x.stages, (s) => typeof s.label === 'string' && typeof s.done === 'boolean'))
		|| !entries(doc.attachments, 'p', (x) => typeof x.file === 'string' && /^p\d+\.\w+$/.test(x.file))
		|| !entries(doc.profile.sections, 's', (x) => typeof x.title === 'string' && x.title && typeof x.content === 'string')
		|| !rows(doc.profile.history, (x) => typeof x.date === 'string' && x.date && typeof x.note === 'string' && x.note)
		|| !entries(doc.assets.accounts, 'a', (x) => Number.isFinite(x.balance) && ACCOUNT_KINDS.includes(x.kind))
		|| !entries(doc.assets.holdings, 'h', (x) => Number.isFinite(x.shares) && price(x.costPrice) && price(x.price)
			&& (x.openDate === null || DATE_RE.test(x.openDate)))) {
		throw new StoreError('data.json 条目或编号不符合当前格式，请检查原文件');
	}
	return doc;
}

export function loadProfile() {
	try {
		return checkProfile(JSON.parse(readFileSync(dataFile(), 'utf8')));
	} catch (error) {
		if (error.code === 'ENOENT') return emptyProfile();
		if (error instanceof StoreError) throw error;
		throw new StoreError('data.json 损坏或读取失败，请检查原文件');
	}
}

/** 原子替换保存：临时文件 + rename，崩溃不会留下半截 JSON。 */
function saveProfile(profile) {
	const file = dataFile();
	const dir = dirname(file);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = join(dir, '.data.json.tmp');
	writeFileSync(tmp, JSON.stringify(profile, null, '\t') + '\n', { mode: 0o600 });
	chmodSync(tmp, 0o600);
	// fsync 数据文件后再 rename：掉电时 rename 不会跑在数据落盘之前。
	const fd = openSync(tmp, 'r+');
	try { fsyncSync(fd); } finally { closeSync(fd); }
	renameSync(tmp, file);
	// 目录 fsync 让 rename 本身也持久化（POSIX 原子替换的最后一步）；
	// 个别文件系统不允许对目录 fsync，失败只影响极端掉电场景，忽略。
	try {
		const dfd = openSync(dir, 'r');
		try { fsyncSync(dfd); } finally { closeSync(dfd); }
	} catch { /* 目录 fsync 不可用则跳过 */ }
}

// The returned profile is the exact snapshot saved by this transaction.
export function mutate(fn) {
	const profile = loadProfile();
	const result = fn(profile);
	profile.meta.updatedAt = new Date().toISOString();
	saveProfile(profile);
	return { result, profile };
}

// ---------------------------------------------------------------------------
// 校验与规范化
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 单行文本：去首尾空白、去掉控制字符、限长。 */
function line(value, { max = 200, required = false, label = 'value' } = {}) {
	if (value !== undefined && value !== null && typeof value !== 'string') {
		throw new StoreError(`${label} 需是字符串`);
	}
	const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
	if (required && text.length === 0) throw new StoreError(`${label} 不能为空`);
	if (text.length > max) throw new StoreError(`${label} 超过 ${max} 字符`);
	return text;
}

/** 多行文本：去控制字符（保留换行）、限长。 */
function text(value, { max = 20000, required = false, label = 'value' } = {}) {
	if (value != null && typeof value !== 'string') throw new StoreError(`${label} 需是字符串`);
	const out = String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
	if (required && out.length === 0) throw new StoreError(`${label} 不能为空`);
	if (out.length > max) throw new StoreError(`${label} 超过 ${max} 字符`);
	return out;
}

/** YYYY-MM-DD（或空）。 */
function ymd(value, { required = false, label = 'date' } = {}) {
	const s = line(value, { max: 10, label });
	if (s === '') {
		if (required) throw new StoreError(`${label} 不能为空（格式 YYYY-MM-DD）`);
		return '';
	}
	if (!DATE_RE.test(s) || Number.isNaN(Date.parse(s))) throw new StoreError(`${label} 需为 YYYY-MM-DD`);
	return s;
}

/** 时间点：YYYY / YYYY-MM / YYYY-MM-DD 皆可，统一存原串便于排序。 */
function when(value, { required = false, label = 'date' } = {}) {
	const s = line(value, { max: 10, label });
	if (s === '') {
		if (required) throw new StoreError(`${label} 不能为空（YYYY / YYYY-MM / YYYY-MM-DD）`);
		return '';
	}
	const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(s);
	if (m === null) throw new StoreError(`${label} 需为 YYYY / YYYY-MM / YYYY-MM-DD`);
	if (m[2] !== undefined) {
		const month = Number(m[2]);
		if (month < 1 || month > 12) throw new StoreError(`${label} 月份需在 01-12`);
		if (m[3] !== undefined) {
			const day = Number(m[3]);
			if (day < 1 || day > 31) throw new StoreError(`${label} 日期需在 01-31`);
		}
	}
	return s;
}

/** 金额：有限数字，四舍五入到分；空串视为未填（null）。 */
function money(value, { label = 'amount' } = {}) {
	if (value === undefined || value === null || value === '') return null;
	const n = typeof value === 'number' ? value : Number(String(value).replace(/[,，\s]/g, ''));
	if (!Number.isFinite(n)) throw new StoreError(`${label} 需是数字`);
	if (Math.abs(n) >= 1e13) throw new StoreError(`${label} 超出可记录范围（|值| < 1e13）`);
	return Math.round(n * 100) / 100;
}

/** 股数：正数，最多 4 位小数。 */
function shares(value, { label = 'shares' } = {}) {
	const n = typeof value === 'number' ? value : Number(String(value).replace(/[,，\s]/g, ''));
	if (!Number.isFinite(n) || n <= 0) throw new StoreError(`${label} 需是正数`);
	return Math.round(n * 10000) / 10000;
}

function tags(value) {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new StoreError('tags 需是字符串数组');
	return value.map((x) => line(x, { max: 40, label: 'tag' })).filter((x) => x !== '');
}

export function validId(id) {
	return typeof id === 'string' && ID_RE.test(id);
}

const IDENTITY_KEYS = Object.keys(emptyIdentity());

/** 基本信息补丁：只接受已知字段，birthDate 校验格式。 */
export function identityPatch(patch) {
	if (patch === null || typeof patch !== 'object') throw new StoreError('patch 需是对象');
	const out = {};
	for (const [key, value] of Object.entries(patch)) {
		if (!IDENTITY_KEYS.includes(key)) continue;
		if (key === 'birthDate') out[key] = ymd(value, { label: 'birthDate' });
		else if (key === 'notes') out[key] = text(value, { max: 2000, label: key });
		else out[key] = line(value, { max: 120, label: key });
	}
	return out;
}

/** 工作经历条目：公司/职位/开始时间必填；在职 = 未填结束时间。 */
export function careerEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('career 需是对象');
	const salaryIn = (input.salary !== null && typeof input.salary === 'object') ? input.salary : {};
	const period = ['monthly', 'annual', 'hourly', 'total', 'other'].includes(salaryIn.period) ? salaryIn.period : 'monthly';
	const startDate = when(input.startDate, { required: true, label: 'startDate' });
	const endDate = when(input.endDate, { label: 'endDate' });
	// 同族格式下字典序即时间序（YYYY < YYYY-MM < YYYY-MM-DD），跨字段先后可直接比较。
	if (endDate !== '' && endDate < startDate) throw new StoreError('endDate 不能早于 startDate');
	return {
		company: line(input.company, { max: 120, required: true, label: 'company' }),
		title: line(input.title, { max: 120, required: true, label: 'title' }),
		location: line(input.location, { max: 120, label: 'location' }),
		startDate,
		endDate,
		content: text(input.content, { max: 20000, label: 'content' }),
		salary: {
			amount: money(salaryIn.amount, { label: 'salary.amount' }),
			currency: line(salaryIn.currency, { max: 8, label: 'salary.currency' }) || 'CNY',
			period,
			notes: text(salaryIn.notes, { max: 500, label: 'salary.notes' }),
		},
	};
}

/** 人际关系条目：姓名与关系必填。 */
export function relationEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('relation 需是对象');
	return {
		name: line(input.name, { max: 120, required: true, label: 'name' }),
		relation: line(input.relation, { max: 120, required: true, label: 'relation' }),
		group: line(input.group, { max: 40, label: 'group' }) || '其他',
		contact: line(input.contact, { max: 200, label: 'contact' }),
		notes: text(input.notes, { max: 4000, label: 'notes' }),
		tags: tags(input.tags),
	};
}

/** 人生感悟条目：日期与正文必填，按时间归档。 */
export function reflectionEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('reflection 需是对象');
	return {
		date: ymd(input.date, { required: true, label: 'date' }),
		title: line(input.title, { max: 200, label: 'title' }),
		content: text(input.content, { max: 20000, required: true, label: 'content' }),
		tags: tags(input.tags),
	};
}

export const MATTER_STATUSES = ['open', 'done', 'dropped'];

/** 事项阶段节点：标签必填（做什么），日期可选（何时）。 */
function stageEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('stage 需是对象');
	return {
		date: ymd(input.date, { label: 'stage.date' }),
		label: line(input.label, { max: 160, required: true, label: 'stage.label' }),
		done: input.done === true,
	};
}

function stageList(value) {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new StoreError('stages 需是数组');
	return value.map(stageEntry);
}

/**
 * 人生事项条目：一件有始有终的事（offer、还款、搬家、手术……）。
 * title=事情本身；start=开始节点；stages=阶段节点（可打勾）；status=是否结束。
 */
export function matterEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('matter 需是对象');
	const status = MATTER_STATUSES.includes(input.status) ? input.status : 'open';
	const start = ymd(input.start, { label: 'start' });
	const end = ymd(input.end, { label: 'end' });
	if (end !== '' && start !== '' && end < start) throw new StoreError('end 不能早于 start');
	return {
		title: line(input.title, { max: 120, required: true, label: 'title' }),
		content: text(input.content, { max: 20000, label: 'content' }),
		subjects: tags(input.subjects),
		start,
		end,
		status,
		stages: stageList(input.stages),
		notes: text(input.notes, { max: 2000, label: 'notes' }),
		tags: tags(input.tags),
	};
}

export const ACCOUNT_KINDS = ['bank', 'pay', 'stock'];

/** 附件（图片）条目：文件本体存 dataFile 同目录 attachments/ 下，档案里只记元数据。 */
export function attachmentEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('attachment 需是对象');
	const MIME_RE = /^image\/(png|jpe?g|webp|gif|heic|heif)$/i;
	const mime = line(input.mime, { max: 100, required: true, label: 'mime' });
	if (!MIME_RE.test(mime)) throw new StoreError(`mime "${mime}" 不在允许的图片类型内`);
	const size = Number(input.size);
	if (!Number.isFinite(size) || size <= 0 || size > 8 * 1024 * 1024) throw new StoreError('size 需在 (0, 8MiB]');
	const file = line(input.file, { max: 120, required: true, label: 'file' });
	if (!/^[\w.-]+$/.test(file)) throw new StoreError(`file "${file}" 需是纯文件名`);
	return {
		name: line(input.name, { max: 200, required: true, label: 'name' }),
		mime: mime.toLowerCase() === 'image/jpg' ? 'image/jpeg' : mime.toLowerCase(),
		size,
		file,
		sha256: /^[0-9a-f]{64}$/i.test(String(input.sha256 ?? '')) ? String(input.sha256).toLowerCase() : '',
		note: text(input.note, { max: 500, label: 'note' }),
	};
}

/** 资产账户条目：银行卡(bank)/支付软件(pay)/股票账户(stock)的余额。 */
export function accountEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('account 需是对象');
	const kind = ACCOUNT_KINDS.includes(input.kind) ? input.kind : null;
	if (kind === null) throw new StoreError(`kind 需是 ${ACCOUNT_KINDS.join(' / ')}`);
	const balance = money(input.balance, { label: 'balance' });
	if (balance === null) throw new StoreError('balance 不能为空');
	return {
		kind,
		name: line(input.name, { max: 120, required: true, label: 'name' }),
		mask: line(input.mask, { max: 32, label: 'mask' }),
		balance,
		currency: line(input.currency, { max: 8, label: 'currency' }) || 'CNY',
		notes: text(input.notes, { max: 500, label: 'notes' }),
	};
}

/** 持仓条目：归属账户（账户 id 或名称）+ 证券代码 + 股数；成本/现价/建仓日可选。 */
export function holdingEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('holding 需是对象');
	const openDate = line(input.openDate, { max: 10, label: 'openDate' });
	if (openDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(openDate)) {
		throw new StoreError('openDate 需是 YYYY-MM-DD（建仓日，供盈利对比用）');
	}
	return {
		account: line(input.account, { max: 120, required: true, label: 'account' }),
		code: line(input.code, { max: 24, required: true, label: 'code' }),
		name: line(input.name, { max: 60, label: 'name' }),
		market: line(input.market, { max: 16, label: 'market' }),
		shares: shares(input.shares, { label: 'shares' }),
		costPrice: money(input.costPrice, { label: 'costPrice' }),
		price: money(input.price, { label: 'price' }),
		openDate: openDate === '' ? null : openDate,
		notes: text(input.notes, { max: 300, label: 'notes' }),
	};
}

/** 画像维度条目：标题必填（同名维度整体更新），正文为长文本。 */
export function profileSectionEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('画像维度需是对象');
	return {
		title: line(input.title, { max: 60, required: true, label: 'title' }),
		content: text(input.content, { max: 20000, label: 'content' }),
	};
}

/** 画像更新记录：日期与说明必填。 */
export function profileHistoryEntry(input) {
	if (input === null || typeof input !== 'object') throw new StoreError('画像更新记录需是对象');
	return {
		date: ymd(input.date, { required: true, label: 'date' }),
		note: text(input.note, { max: 2000, required: true, label: 'note' }),
	};
}

// ---------------------------------------------------------------------------
// 汇总视图（面板 GET 与部分工具输出共用）
// ---------------------------------------------------------------------------

/** 由生日计算周岁；未知返回 null。 */
export function ageOf(birthDate) {
	if (typeof birthDate !== 'string' || !DATE_RE.test(birthDate)) return null;
	const parts = birthDate.split('-').map(Number);
	// 用本地时区构造与比较：生日是本地历法概念，避免 UTC 日界在东八区凌晨少算一岁。
	const birth = new Date(parts[0], parts[1] - 1, parts[2]);
	if (Number.isNaN(birth.getTime())) return null;
	const now = new Date();
	let age = now.getFullYear() - birth.getFullYear();
	const beforeBirthday = now.getMonth() < birth.getMonth()
		|| (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate());
	if (beforeBirthday) age -= 1;
	return age >= 0 && age < 150 ? age : null;
}

function holdingValue(holding) {
	return Math.round(holding.shares * (holding.price ?? holding.costPrice ?? 0) * 100) / 100;
}

/**
 * 资产汇总：按币种聚合银行/支付/股票账户余额与持仓市值。
 * grand = 三类账户余额 + 持仓市值（各分量同时返回，UI 可分开呈现）。
 */
export function assetsView({ accounts, holdings }) {
	const totals = Object.create(null);
	const ensure = (currency) => {
		if (totals[currency] === undefined) {
			totals[currency] = { bank: 0, pay: 0, stock: 0, holdings: 0, grand: 0 };
		}
		return totals[currency];
	};
	for (const account of accounts) {
		const bucket = ensure(account.currency || 'CNY');
		if (account.kind === 'bank') bucket.bank += account.balance;
		else if (account.kind === 'pay') bucket.pay += account.balance;
		else if (account.kind === 'stock') bucket.stock += account.balance;
	}
	for (const holding of holdings) {
		// 持仓市值默认记 CNY；非 A 股账户请在账户余额里体现币种。
		ensure('CNY').holdings += holdingValue(holding);
	}
	for (const bucket of Object.values(totals)) {
		bucket.bank = Math.round(bucket.bank * 100) / 100;
		bucket.pay = Math.round(bucket.pay * 100) / 100;
		bucket.stock = Math.round(bucket.stock * 100) / 100;
		bucket.holdings = Math.round(bucket.holdings * 100) / 100;
		bucket.grand = Math.round((bucket.bank + bucket.pay + bucket.stock + bucket.holdings) * 100) / 100;
	}
	return { totals: { ...totals }, accountCount: accounts.length, holdingCount: holdings.length };
}

/** 事项视图：status==='open' 排前；其余按开始节点倒序，空开始垫底。附派生 nextStage。 */
function matterViewEntry(entry) {
	const { stages } = entry;
	const nextStage = stages.find((stage) => !stage.done) ?? null;
	const pending = stages.filter((stage) => !stage.done).length;
	return { ...entry, nextStage, pendingStages: pending };
}

/** 全档案视图：面板 GET 返回这个（含派生字段，不含内部约定）。 */
export function profileView(profile) {
	const career = [...profile.career].sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
	const reflections = [...profile.reflections].sort((a, b) => String(b.date).localeCompare(String(a.date)));
	const rank = (m) => (m.status === 'open' ? 0 : 1);
	const matters = [...profile.matters].sort((a, b) =>
		(rank(a) - rank(b))
		|| String(b.start ?? '').localeCompare(String(a.start ?? '')),
	);
	return {
		identity: { ...profile.identity, age: ageOf(profile.identity.birthDate) },
		career: career.map((entry) => ({ ...entry, current: !entry.endDate })),
		relations: [...profile.relations],
		reflections,
		matters: matters.map(matterViewEntry),
		profile: {
			sections: [...profile.profile.sections],
			// 时间线按日期倒序（与感悟一致），磁盘上保持追加顺序。
			history: [...profile.profile.history].sort((a, b) =>
				String(b.date).localeCompare(String(a.date))),
		},
		attachments: [...profile.attachments].sort((a, b) =>
			String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''))),
		assets: {
			...profile.assets,
			totals: assetsView(profile.assets),
		},
		meta: { ...profile.meta },
	};
}
