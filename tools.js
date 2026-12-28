/**
 * dsh-myinfo — agent 工具：personal_identity / personal_career /
 * personal_relations / personal_reflections / personal_matters /
 * personal_assets / personal_profile，外加一次性摘要工具 personal_context
 * （对话中实时拉取用户个人上下文）与跨档案模糊搜索 personal_search
 * （一个关键词查全部类别）。
 *
 * 工具是档案的唯一写入方之一（另一方是设置页面板）；两者共用 store.js
 * 的校验与 mutate 事务。list/get 返回结构化 JSON，render 同时给出可读
 * 的 Markdown 摘要。
 */
import {
	StoreError, accountEntry, careerEntry, holdingEntry, identityPatch,
	loadProfile, mutate, profileView, reflectionEntry, relationEntry, validId,
	matterEntry, profileSectionEntry, profileHistoryEntry,
} from './store.js';
import { nextIdIn } from './ids.js';
import { buildBench } from './bench.js';

const OBJ_SCHEMA = { type: 'object', additionalProperties: true };

function block(text) {
	return [{ type: 'text', text }];
}

/**
 * 渲染入口解包：add/update/delete 等动作返回 {id, action, profile: 完整视图} 包装，
 * get/list 直接返回完整视图。完整视图 v0.13 起自带 profile（画像）键，不能再用
 * 「有 profile 键」判包装——改用「有 profile 且没有 identity」判包装（包装绝无
 * identity，完整视图必有）。
 */
function unwrapView(v) {
	return v !== null && typeof v === 'object' && v.profile !== undefined && v.identity === undefined && !v.detail
		? v.profile : v;
}

function str(args, key) {
	return typeof args[key] === 'string' ? args[key].trim() : '';
}

function fmtMoney(value, currency = 'CNY') {
	if (value === null || value === undefined) return '—';
	const symbol = currency === 'CNY' ? '¥' : currency + ' ';
	return symbol + Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

function renderIdentity(view) {
	const id = view.identity;
	const rows = [
		['姓名', id.name], ['性别', id.gender], ['出生日期', id.birthDate],
		['年龄', id.age === null ? '' : `${id.age} 岁`], ['出生地', id.birthplace],
		['归属地', id.origin], ['现居地', id.residence], ['电话', id.phone], ['邮箱', id.email],
	];
	const lines = ['### 基本信息'];
	for (const [label, value] of rows) if (value) lines.push(`- **${label}**：${value}`);
	if (id.notes) lines.push(`- 备注：${id.notes}`);
	if (lines.length === 1) lines.push('（尚未填写，用 personal_identity 的 patch 动作录入）');
	return lines.join('\n');
}

function periodOf(entry) {
	return entry.endDate ? `${entry.startDate} ~ ${entry.endDate}` : `${entry.startDate} 至今`;
}

function salaryOf(entry) {
	const s = entry.salary ?? {};
	if (s.amount === null || s.amount === undefined) return s.notes || '';
	const unit = { monthly: '/月', annual: '/年', hourly: '/时', total: '合计', other: '' }[s.period] ?? '';
	return fmtMoney(s.amount, s.currency) + unit + (s.notes ? `（${s.notes}）` : '');
}

// A scoped read returns a single record and never falls back to the full dossier.
function readOne(category, id) {
	if (!validId(id)) throw new StoreError('get 需要有效 id');
	const view = profileView(loadProfile());
	const rows = category === 'profile' ? view.profile.sections : view[category];
	const found = rows.filter((row) => row.id === id);
	if (found.length !== 1) throw new StoreError('未找到唯一记录，请重新查询 id');
	return { detail: true, [category]: category === 'profile' ? { sections: found, history: [] } : found };
}

function preview(value, limit) {
	const chars = Array.from(value);
	return chars.length <= limit ? value : chars.slice(0, limit).join('') + '…';
}

function reading(view, entry, field) {
	const value = entry[field];
	if (view.detail) return value;
	const short = preview(value, 160);
	return short === value ? value : short + '（get 读取全文，id ' + entry.id + '）';
}

function renderCareer(view) {
	if (view.career.length === 0) return '### 工作经历\n（空，用 personal_career 的 add 动作录入）';
	const lines = ['### 工作经历'];
	for (const entry of view.career) {
		const parts = [entry.company, entry.title, entry.location].filter(Boolean).join(' · ');
		lines.push(`- **${parts}**${entry.current ? '（在职）' : ''}`);
		lines.push(`  ${periodOf(entry)}${salaryOf(entry) ? ' · ' + salaryOf(entry) : ''}`);
		if (entry.content) lines.push(`  ${reading(view, entry, 'content')}`);
	}
	return lines.join('\n');
}

function renderRelations(view) {
	if (view.relations.length === 0) return '### 周围的人\n（空，用 personal_relations 的 add 动作录入）';
	const lines = ['### 周围的人'];
	for (const entry of view.relations) {
		const tags = (entry.tags ?? []).length > 0 ? ` [${entry.tags.join(', ')}]` : '';
		lines.push(`- **${entry.name}** — ${entry.relation}（${entry.group}）${tags}`);
		if (entry.contact) lines.push(`  联系方式：${entry.contact}`);
		if (entry.notes) lines.push(`  ${reading(view, entry, 'notes')}`);
	}
	return lines.join('\n');
}

function renderReflections(view) {
	if (view.reflections.length === 0) return '### 人生感悟\n（空，用 personal_reflections 的 add 动作按日期记录）';
	const lines = ['### 人生感悟（按时间倒序）'];
	let year = '';
	for (const entry of view.reflections) {
		const y = entry.date.slice(0, 4);
		if (y !== year) {
			year = y;
			lines.push(`\n**${y}**`);
		}
		const title = entry.title ? `《${entry.title}》` : '';
		const tags = (entry.tags ?? []).length > 0 ? ` [${entry.tags.join(', ')}]` : '';
		lines.push(`- ${entry.date} ${title}${tags}`);
		lines.push(`  ${reading(view, entry, 'content')}`);
	}
	return lines.join('\n');
}

function renderMatters(view) {
	const STATUS_LABELS = { open: '进行中', done: '已完成', dropped: '已放弃' };
	const matters = view.matters || [];
	if (matters.length === 0) return '### 人生事项\n（空，用 personal_matters 的 add 动作记录一件有始有终的事）';
	const lines = ['### 人生事项（进行中在前）'];
	for (const entry of matters) {
		const subjects = (entry.subjects ?? []).length > 0 ? `｜主体：${entry.subjects.join('、')}` : '';
		const window = `${entry.start || '—'} → ${entry.status === 'open' ? '（未结束）' : entry.end || STATUS_LABELS[entry.status]}`;
		lines.push(`\n**${entry.title}** [${STATUS_LABELS[entry.status] ?? entry.status}] ${window}${subjects}`);
		if (entry.content) lines.push(reading(view, entry, 'content'));
		for (const stage of entry.stages) {
			const mark = stage.done ? 'x' : ' ';
			const date = stage.date ? `${stage.date} ` : '';
			lines.push(`- [${mark}] ${date}${stage.label}`);
		}
		if (entry.notes) lines.push(`备注：${entry.notes}`);
	}
	return lines.join('\n');
}

/** 画像渲染：每个维度一段（标题加粗 + 原文），末尾附更新记录时间线。 */
function renderProfile(view) {
	const portrait = view.profile || { sections: [], history: [] };
	if (portrait.sections.length === 0 && portrait.history.length === 0) {
		return '### 画像\n（空，用 personal_profile 的 upsert-section 动作记录对用户的理解）';
	}
	const lines = ['### 画像'];
	for (const section of portrait.sections) {
		lines.push(`\n**${section.title}**`);
		if (section.content) lines.push(section.content);
	}
	if (portrait.history.length > 0) {
		lines.push('\n**更新记录**');
		for (const entry of portrait.history) lines.push(`- ${entry.date}：${entry.note}`);
	}
	return lines.join('\n');
}

function renderAssets(view) {
	const lines = ['### 资产台账'];
	const { accounts, holdings, totals } = view.assets;
	if (accounts.length === 0 && holdings.length === 0) {
		lines.push('（空，用 personal_assets 的 save-account / save-holding 动作录入）');
		return lines.join('\n');
	}
	const byKind = { bank: '银行卡', pay: '支付软件', stock: '股票账户' };
	for (const kind of ['bank', 'pay', 'stock']) {
		const list = accounts.filter((x) => x.kind === kind);
		if (list.length === 0) continue;
		lines.push(`\n**${byKind[kind]}**`);
		for (const account of list) {
			const mask = account.mask ? `（${account.mask}）` : '';
			lines.push(`- ${account.name}${mask}：${fmtMoney(account.balance, account.currency)}${account.notes ? ' · ' + account.notes : ''}`);
		}
	}
	if (holdings.length > 0) {
		lines.push('\n**持仓明细**');
		const accountName = new Map(accounts.map((x) => [x.id, x.name + (x.mask ? `（${x.mask}）` : '')]));
		for (const holding of holdings) {
			const price = holding.price ?? holding.costPrice;
			const value = price === null || price === undefined ? null : Math.round(holding.shares * price * 100) / 100;
			lines.push(
				`- ${accountName.get(holding.account) ?? holding.account} · ${holding.code}${holding.name ? ' ' + holding.name : ''}：`
				+ `${holding.shares} 股，成本 ${holding.costPrice === null ? '—' : holding.costPrice}，`
				+ `现价 ${holding.price === null || holding.price === undefined ? '—' : holding.price}`
				+ (value === null ? '' : `，市值 ${fmtMoney(value)}`),
			);
		}
	}
	for (const [currency, bucket] of Object.entries(totals.totals ?? {})) {
		lines.push(`\n**合计（${currency}）**：现金 ${fmtMoney(bucket.bank + bucket.pay)} + 股票账户 ${fmtMoney(bucket.stock)} + 持仓市值 ${fmtMoney(bucket.holdings)} = **${fmtMoney(bucket.grand)}**`);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 个人上下文摘要（personal_context）：一次调用给全对话所需的背景
// ---------------------------------------------------------------------------

/** 把完整档案压成对话可用的上下文摘要（身份 / 在职 / 身边的人 / 最新感悟 / 资产合计）。 */
function contextDigest(profile) {
	const view = profileView(profile);
	const career = view.career || [];
	const current = career.find((x) => x.current) || null;
	const relations = view.relations || [];
	const reflections = view.reflections || []; // profileView 已按日期倒序
	const latest = reflections[0] || null;
	const assets = view.assets || { accounts: [], holdings: [], totals: { totals: {} } };
	const totals = (assets.totals && assets.totals.totals) || {};
	const accountName = new Map(assets.accounts.map((x) => [x.id, x.name]));
	const matters = view.matters || [];
	const openMatters = matters.filter((x) => x.status === 'open').slice(0, 5);
	return {
		identity: view.identity,
		currentJob: current === null ? null : {
			company: current.company,
			title: current.title,
			since: current.startDate,
			location: current.location || '',
			salary: current.salary || null,
		},
		careerCount: career.length,
		relations: relations.slice(0, 8).map((x) => ({ name: x.name, relation: x.relation, group: x.group || '' })),
		relationCount: relations.length,
		openMatters: openMatters.map((x) => ({
			id: x.id,
			title: x.title,
			subjects: x.subjects ?? [],
			start: x.start || '',
			nextStage: x.nextStage === null ? null : { date: x.nextStage.date || '', label: x.nextStage.label },
			pendingStages: x.pendingStages,
		})),
		matterCount: matters.length,
		latestReflection: latest === null ? null : {
			date: latest.date,
			title: latest.title || '',
			excerpt: preview(String(latest.content || ''), 160),
		},
		reflectionCount: reflections.length,
		assets: {
			totals,
			accountCount: (assets.totals && assets.totals.accountCount) || assets.accounts.length,
			holdingCount: (assets.totals && assets.totals.holdingCount) || assets.holdings.length,
			topHoldings: (assets.holdings || []).slice(0, 5).map((x) => ({
				account: accountName.get(x.account) ?? x.account,
				code: x.code,
				name: x.name || '',
				shares: x.shares,
				marketValue: x.price === null || x.price === undefined ? null : Math.round(x.shares * x.price * 100) / 100,
			})),
		},
		meta: view.meta,
	};
}

/** 摘要的可读渲染：一段紧凑的 Markdown，适合直接进入对话上下文。 */
function renderContext(digest) {
	const lines = ['### 个人上下文'];
	const id = digest.identity || {};
	const who = [id.name, id.gender, id.age !== null && id.age !== undefined ? `${id.age} 岁` : '', id.residence].filter(Boolean).join(' · ');
	lines.push(who || '（身份信息未填写，用 personal_identity 的 patch 录入）');
	if (id.birthplace || id.origin) lines.push(`出生地 ${id.birthplace || '—'} · 归属地 ${id.origin || '—'}`);
	if (digest.currentJob) {
		const j = digest.currentJob;
		const salary = j.salary && j.salary.amount
			? `，${j.salary.period === 'monthly' ? '月薪' : j.salary.period === 'annual' ? '年薪' : '薪资'} ${fmtMoney(j.salary.amount, j.salary.currency || 'CNY')}`
			: '';
		lines.push(`\n**在职**：${j.title} · ${j.company}（${j.since} 起${j.location ? '，' + j.location : ''}${salary}）｜共 ${digest.careerCount} 段经历`);
	} else {
		lines.push(`\n**在职**：无记录｜共 ${digest.careerCount} 段经历`);
	}
	if (digest.relationCount === 0) {
		lines.push('**身边的人**：暂无记录');
	} else {
		const names = digest.relations.map((r) => `${r.name}（${r.relation}${r.group ? '·' + r.group : ''}）`).join('、');
		lines.push(`**身边的人**：${names}${digest.relationCount > 8 ? ` 等 ${digest.relationCount} 人` : ''}`);
	}
	if (digest.latestReflection) {
		const r = digest.latestReflection;
		lines.push(`**最新感悟**（${r.date}）：${r.title ? r.title + ' —— ' : ''}${r.excerpt}`);
	} else {
		lines.push('**最新感悟**：暂无记录');
	}
	if ((digest.openMatters ?? []).length > 0) {
		const items = digest.openMatters.map((m) => {
			const next = m.nextStage ? `（下一步${m.nextStage.date ? ' ' + m.nextStage.date : ''}：${m.nextStage.label}）` : '';
			return `${m.title}${next}`;
		});
		lines.push(`**进行中的事项**：${items.join('；')}`);
	}
	const buckets = Object.entries(digest.assets.totals || {});
	if (buckets.length === 0 && digest.assets.accountCount === 0) {
		lines.push('**资产**：暂无记录');
	} else {
		for (const [currency, bucket] of buckets) {
			lines.push(
				`**资产（${currency}）**：现金 ${fmtMoney(bucket.bank + bucket.pay, currency)} + 股票账户 ${fmtMoney(bucket.stock, currency)}`
				+ ` + 持仓市值 ${fmtMoney(bucket.holdings, currency)} = **${fmtMoney(bucket.grand, currency)}**`
				+ `（${digest.assets.accountCount} 账户 / ${digest.assets.holdingCount} 持仓）`,
			);
		}
		if (digest.assets.topHoldings.length > 0) {
			lines.push(`主要持仓：${digest.assets.topHoldings.map((x) => `${x.name || x.code}(${x.code}) ×${x.shares}${x.marketValue === null ? '' : '，市值 ' + fmtMoney(x.marketValue)}`).join('；')}`);
		}
	}
	lines.push('\n（各类完整明细可用 personal_search 按类别检索，再按 id 用 get 读取原文。）');
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 跨档案模糊搜索（personal_search）：一个关键词查全部分类
// ---------------------------------------------------------------------------

const CATEGORY_LABELS = {
	identity: '基本信息', career: '工作经历', relations: '周围的人',
	reflections: '人生感悟', matters: '人生事项', profile: '画像', accounts: '资产账户', holdings: '持仓',
};

const ACCOUNT_KIND_LABELS = { bank: '银行卡', pay: '支付软件', stock: '股票账户' };

const IDENTITY_FIELDS = [
	['name', '姓名'], ['gender', '性别'], ['birthDate', '出生日期'], ['birthplace', '出生地'],
	['origin', '归属地'], ['residence', '现居地'], ['phone', '电话'], ['email', '邮箱'], ['notes', '备注'],
];

/** 把档案视图摊平成可搜索单元：每条含类别、标题、副标题与可命中字段（键 / 中文标签 / 文本值）。 */
function searchableRecords(view, includeProfile) {
	const keep = (fields) => fields.filter(([, , value]) => String(value ?? '') !== '');
	const records = [];
	const identity = view.identity ?? {};
	const idFields = keep(IDENTITY_FIELDS.map(([key, label]) => [key, label, identity[key]]));
	if (idFields.length > 0) {
		records.push({ category: 'identity', id: '', title: '基本信息', subtitle: '', fields: idFields, entry: null });
	}
	for (const entry of view.career ?? []) {
		records.push({
			category: 'career',
			id: entry.id,
			title: [entry.company, entry.title].filter(Boolean).join(' · '),
			subtitle: entry.current ? '在职' : periodOf(entry),
			fields: keep([
				['company', '公司', entry.company], ['title', '职位', entry.title], ['location', '地点', entry.location],
				['startDate', '开始时间', entry.startDate], ['endDate', '结束时间', entry.endDate],
				['content', '工作内容', entry.content], ['salaryNotes', '薪资备注', entry.salary?.notes],
			]),
			entry,
		});
	}
	for (const entry of view.relations ?? []) {
		records.push({
			category: 'relations',
			id: entry.id,
			title: entry.name,
			subtitle: entry.relation,
			fields: keep([
				['name', '姓名', entry.name], ['relation', '关系', entry.relation], ['group', '分组', entry.group],
				['contact', '联系方式', entry.contact], ['notes', '备注', entry.notes],
				['tags', '标签', (entry.tags ?? []).join(' ')],
			]),
			entry,
		});
	}
	for (const entry of view.reflections ?? []) {
		records.push({
			category: 'reflections',
			id: entry.id,
			title: entry.title || entry.date,
			subtitle: entry.date,
			fields: keep([
				['date', '日期', entry.date], ['title', '标题', entry.title],
				['content', '正文', entry.content], ['tags', '标签', (entry.tags ?? []).join(' ')],
			]),
			entry,
		});
	}
	for (const entry of view.matters ?? []) {
		records.push({
			category: 'matters',
			id: entry.id,
			title: entry.title,
			subtitle: entry.status === 'open' ? '进行中' : entry.status === 'done' ? '已完成' : '已放弃',
			fields: keep([
				['title', '事项', entry.title], ['content', '内容', entry.content],
				['subjects', '涉及主体', (entry.subjects ?? []).join(' ')],
				['start', '开始', entry.start], ['end', '结束', entry.end],
				['stages', '阶段节点', (entry.stages ?? []).map((s) => `${s.date || ''} ${s.label}`).join(' ')],
				['notes', '备注', entry.notes], ['tags', '标签', (entry.tags ?? []).join(' ')],
			]),
			entry,
		});
	}
	// Portraits are opt-in. Ordinary searches keep the existing scope.
	for (const section of includeProfile ? view.profile.sections : []) {
		records.push({
			category: 'profile', id: section.id, title: section.title, subtitle: '',
			fields: keep([['title', '维度', section.title], ['content', '正文', section.content]]),
			entry: null,
		});
	}
	const accountName = new Map((view.assets?.accounts ?? []).map((x) => [x.id, x.name]));
	for (const entry of view.assets?.accounts ?? []) {
		records.push({
			category: 'accounts',
			id: entry.id,
			title: entry.name,
			subtitle: ACCOUNT_KIND_LABELS[entry.kind] ?? entry.kind,
			fields: keep([
				['name', '名称', entry.name], ['kind', '类型', ACCOUNT_KIND_LABELS[entry.kind] ?? entry.kind],
				['mask', '标识', entry.mask], ['currency', '币种', entry.currency], ['notes', '备注', entry.notes],
			]),
			entry,
		});
	}
	for (const entry of view.assets?.holdings ?? []) {
		const owner = accountName.get(entry.account) ?? entry.account;
		records.push({
			category: 'holdings',
			id: entry.id,
			title: `${entry.code}${entry.name ? ' ' + entry.name : ''}`,
			subtitle: owner,
			fields: keep([
				['account', '归属账户', owner], ['code', '代码', entry.code], ['name', '名称', entry.name],
				['market', '市场', entry.market], ['notes', '备注', entry.notes],
			]),
			entry,
		});
	}
	return records;
}

/** 多关键词 AND 匹配：全部关键词都命中（大小写不敏感包含）才算该条命中，返回命中字段的中文标签。 */
function matchRecord(record, terms) {
	const matched = new Map();
	for (const term of terms) {
		let hit = false;
		for (const [key, label, value] of record.fields) {
			if (String(value).toLowerCase().includes(term)) {
				matched.set(key, label);
				hit = true;
			}
		}
		if (!hit) return null;
	}
	return [...matched.values()];
}

/** 长文本里截取首个命中附近的窗口做摘要；未命中返回 null。 */
function snippetAround(text, term, radius = 40) {
	const s = String(text);
	const index = s.toLowerCase().indexOf(term);
	if (index < 0) return null;
	const start = Math.max(0, index - radius);
	const end = Math.min(s.length, index + term.length + radius);
	return (start > 0 ? '…' : '') + s.slice(start, end).replace(/\s+/g, ' ') + (end < s.length ? '…' : '');
}

/** 搜索结果里的条目副本：超长正文字段换成命中窗口摘要，避免一次搜索输出整篇感悟。 */
function excerptEntry(entry, terms) {
	if (entry === null || entry === undefined) return null;
	const out = { ...entry };
	for (const key of ['content', 'notes']) {
		const value = out[key];
		if (typeof value !== 'string' || value.length <= 400) continue;
		const parts = [];
		for (const term of terms) {
			const s = snippetAround(value, term, 60);
			if (s !== null && !parts.includes(s)) parts.push(s);
		}
		out[key] = preview(parts.length ? parts.join(' …… ') : value, 400) + '（摘录）';
	}
	return out;
}

/** 搜索主逻辑：query 空格分词（AND），categories 可限定类别；返回按类别分组的命中与计数。 */
function searchProfile(profile, query, categories) {
	const terms = [...new Set(String(query ?? '').toLowerCase().split(/\s+/).filter((x) => x !== ''))];
	if (terms.length === 0) throw new StoreError('query 不能为空');
	let wanted = null;
	if (categories !== null && categories !== undefined) {
		wanted = new Set(categories.filter((x) => CATEGORY_LABELS[x] !== undefined));
		if (wanted.size === 0) throw new StoreError(`categories 需是 ${Object.keys(CATEGORY_LABELS).join(' / ')} 的子集`);
	}
	const view = profileView(profile);
	const results = [];
	for (const record of searchableRecords(view, wanted?.has('profile'))) {
		if (wanted !== null && !wanted.has(record.category)) continue;
		const matchedFields = matchRecord(record, terms);
		if (matchedFields === null) continue;
		let snippet = null;
		for (const [key, , value] of record.fields) {
			if (key !== 'content' && key !== 'notes' && key !== 'salaryNotes') continue;
			for (const term of terms) {
				snippet = snippetAround(value, term);
				if (snippet !== null) break;
			}
			if (snippet !== null) break;
		}
		results.push({
			category: record.category,
			categoryLabel: CATEGORY_LABELS[record.category],
			id: record.id,
			title: record.title,
			subtitle: record.subtitle,
			matchedFields,
			snippet,
			entry: excerptEntry(record.entry, terms),
		});
	}
	const counts = {};
	for (const key of Object.keys(CATEGORY_LABELS)) counts[key] = 0;
	for (const r of results) counts[r.category] += 1;
	return { query: String(query), terms, total: results.length, counts, results };
}

function renderSearch(output) {
	const lines = [`### 个人档案搜索：“${output.query}”`];
	if (output.total === 0) {
		lines.push('没有命中。可换关键词重试；总览用 personal_context，画像偏好需指定 profile 类别。');
		return lines.join('\n');
	}
	const parts = Object.entries(output.counts).filter(([, n]) => n > 0).map(([k, n]) => `${CATEGORY_LABELS[k]} ${n}`).join(' · ');
	lines.push(`命中 **${output.total}** 条（${parts}）`);
	let category = '';
	for (const r of output.results) {
		if (r.category !== category) {
			category = r.category;
			lines.push(`\n**${r.categoryLabel}**`);
		}
		const idPart = r.id ? `（id: ${r.id}）` : '';
		const sub = r.subtitle ? ` — ${r.subtitle}` : '';
		lines.push(`- **${r.title}**${sub}${idPart} ← 命中 [${r.matchedFields.join('、')}]`);
		if (r.snippet !== null) lines.push(`  ${r.snippet}`);
	}
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 行情刷新（personal_assets refresh-prices）：腾讯免费行情接口，免依赖零配置
// 只发送证券代码（公开市场数据），绝不发送任何账户信息。
// ---------------------------------------------------------------------------

const QUOTE_API = 'https://qt.gtimg.cn/q=';

/** market 字段 → 腾讯代码前缀；兼容常见中英文写法（sh/沪、sz/深、bj/北、hk/港、us/美）。 */
const QUOTE_PREFIX_BY_MARKET = [
	[/^(sh|sse|sha)$/i, 'sh'], [/沪|上海/, 'sh'],
	[/^(sz|szse)$/i, 'sz'], [/深/, 'sz'],
	[/^(bj|bse|neeq)$/i, 'bj'], [/北/, 'bj'],
	[/^(hk|hkex)$/i, 'hk'], [/港/, 'hk'],
	[/^(us|usa)$/i, 'us'], [/美/, 'us'],
];

export function quotePrefixOf(market) {
	const m = String(market ?? '').trim();
	if (m === '') return '';
	for (const [re, prefix] of QUOTE_PREFIX_BY_MARKET) {
		if (re.test(m)) return prefix;
	}
	return '';
}

/** market 留空时按代码推断：6 位数字按首位分流 A 股三市，5 位数字视为港股，含字母视为美股。 */
export function inferPrefixByCode(code) {
	const c = String(code ?? '').trim();
	if (/^\d{5}$/.test(c)) return 'hk';
	if (/^\d{6}$/.test(c)) {
		if (c.startsWith('92')) return 'bj';
		if (/^[69]/.test(c)) return 'sh';
		if (/^[023]/.test(c)) return 'sz';
		if (/^[48]/.test(c)) return 'bj';
		return '';
	}
	if (/^[A-Za-z][A-Za-z0-9.]{0,10}$/.test(c)) return 'us';
	return '';
}

/**
 * 批量拉取腾讯行情：一次请求多个代码，GBK 解码，解析出 名称/现价/昨收。
 * 返回 Map<小写symbol, {name, code, price, prevClose}>；接口没返回的代码不在 Map 里。
 */
export async function fetchQuotes(symbols, fetchImpl) {
	const fetchFn = fetchImpl ?? globalThis.fetch;
	if (typeof fetchFn !== 'function') throw new StoreError('当前运行时没有可用的 fetch');
	if (symbols.length === 0) return new Map();
	let response;
	try {
		response = await fetchFn(QUOTE_API + symbols.join(','), {
			headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*' },
			signal: AbortSignal.timeout(10_000),
		});
	} catch (err) {
		throw new StoreError(`行情接口不可达（${err?.message ?? err}）`);
	}
	if (!response.ok) throw new StoreError(`行情接口 HTTP ${response.status}`);
	const buffer = await response.arrayBuffer();
	let text;
	try {
		text = new TextDecoder('gbk').decode(buffer);
	} catch {
		text = new TextDecoder('utf-8').decode(buffer); // 名字可能乱码，数字字段仍可解析
	}
	const quotes = new Map();
	for (const match of text.matchAll(/v_([A-Za-z0-9.]+)="([^"]*)"/g)) {
		const parts = match[2].split('~');
		const price = Number(parts[3]);
		if (parts.length > 4 && Number.isFinite(price) && price > 0) {
			quotes.set(match[1].toLowerCase(), {
				name: parts[1], code: parts[2], price,
				prevClose: Number(parts[4]) || null,
			});
		}
	}
	return quotes;
}

/** refresh-prices 主逻辑：解析全部持仓 → 一次批量行情 → 回写现价（顺带补空名称）。 */
async function refreshPrices() {
	const profile = loadProfile();
	if (profile.assets.holdings.length === 0) {
		throw new StoreError('没有持仓可刷新，先用 save-holding 录入');
	}
	const failures = [];
	const targets = [];
	for (const holding of profile.assets.holdings) {
		const prefix = quotePrefixOf(holding.market) || inferPrefixByCode(holding.code);
		if (prefix === '') {
			failures.push({ id: holding.id, code: holding.code, reason: '无法识别市场（market 留空且代码无法推断），请补 market：SH/SZ/BJ/HK/US' });
			continue;
		}
		const body = prefix === 'hk' ? String(holding.code).replace(/\D/g, '').padStart(5, '0') : String(holding.code).trim();
		targets.push({ id: holding.id, code: holding.code, symbol: (prefix + body).toLowerCase() });
	}
	if (targets.length === 0) {
		return { action: 'refresh-prices', updated: 0, updates: [], failures, profile: profileView(loadProfile()) };
	}
	const quotes = await fetchQuotes(targets.map((x) => x.symbol));
	if (quotes.size === 0) throw new StoreError('行情接口没有返回任何报价（代码可能全部无效）');
	const byId = new Map(profile.assets.holdings.map((x) => [x.id, x]));
	const updates = [];
	for (const target of targets) {
		const holding = byId.get(target.id);
		const quote = quotes.get(target.symbol);
		if (holding === undefined) continue;
		if (quote === undefined) {
			failures.push({ id: target.id, code: target.code, reason: `行情接口未返回 ${target.symbol}（停牌或代码有误）` });
			continue;
		}
		updates.push({
			id: target.id,
			code: holding.code,
			name: holding.name || quote.name,
			oldPrice: holding.price ?? null,
			newPrice: Math.round(quote.price * 100) / 100,
			changePct: quote.prevClose ? Math.round(((quote.price - quote.prevClose) / quote.prevClose) * 10000) / 100 : null,
		});
	}
	if (updates.length > 0) {
		mutate((current) => {
			const map = new Map(current.assets.holdings.map((x) => [x.id, x]));
			for (const u of updates) {
				const holding = map.get(u.id);
				if (holding === undefined) continue;
				holding.price = u.newPrice;
				if (!holding.name && u.name) holding.name = u.name;
			}
		});
	}
	return {
		action: 'refresh-prices',
		updated: updates.length,
		updates,
		failures,
		quotesAt: new Date().toISOString(),
		profile: profileView(loadProfile()),
	};
}

/** bench 渲染：每只持仓一行"我 vs 沪深300 vs 同行业中位"，跑赢跑输一眼可见。 */
function renderBench(output) {
	const sign = (x) => (x === null || x === undefined ? '—' : `${x >= 0 ? '+' : ''}${x}%`);
	const lines = [`### 盈利对比（区间 = 建仓日 → 最新收盘，基准 ${output.index}）`];
	if (!Array.isArray(output.rows) || output.rows.length === 0) {
		lines.push('没有持仓可对比。');
		return lines.join('\n');
	}
	for (const row of output.rows) {
		const title = `${row.name || row.code}（${row.code}）`;
		if (row.skipped !== undefined) {
			lines.push(`- ${title}：${row.skipped}`);
			continue;
		}
		lines.push(`- **${title}** ${row.openDate} 起：我 **${sign(row.mine ?? row.stock)}** ｜ 沪深300 ${sign(row.index)} ｜ ${row.industry}同行业中位 ${sign(row.peerMedian)}（区间 ${sign(row.peerWorst)} ~ ${sign(row.peerBest)}）`);
		if (row.verdict !== null) lines.push(`  → ${row.verdict}`);
		if (Array.isArray(row.peers) && row.peers.length > 0) {
			lines.push(`  对照：${row.peers.map((p) => `${p.code} ${sign(p.ret)}`).join('，')}`);
		}
	}
	lines.push(`\n（对比基准与同行业票可在数据目录 bench.json 里改；建仓日用 save-holding 的 openDate 维护。数据：腾讯日K，前复权。）`);
	return lines.join('\n');
}

function renderRefresh(output) {
	const lines = ['### 行情刷新'];
	if (output.updates.length > 0) {
		lines.push(`更新 ${output.updates.length} 条现价：`);
		for (const u of output.updates) {
			const pct = u.changePct === null ? '' : `（今日 ${u.changePct >= 0 ? '+' : ''}${u.changePct}%）`;
			lines.push(`- ${u.name || u.code}：${u.oldPrice ?? '—'} → **${u.newPrice}**${pct}`);
		}
	} else {
		lines.push('没有可更新的报价。');
	}
	if (output.failures.length > 0) {
		lines.push(`\n**未更新 ${output.failures.length} 条**：`);
		for (const f of output.failures) lines.push(`- ${f.code || f.id}：${f.reason}`);
	}
	lines.push('\n' + renderAssets(output.profile));
	return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 通用 add/update/delete 逻辑
// ---------------------------------------------------------------------------

/**
 * 把规范化后的条目写进档案列表：id 非空则整体替换该条，否则追加新条。
 * listFn(profile) 取目标数组；kind 决定 id 前缀。
 */
function upsertInto(listFn, kind, value, id, label) {
	return mutate((profile) => {
		const list = listFn(profile);
		if (id !== '') {
			if (!validId(id)) throw new StoreError(`${label} id 非法`);
			const index = list.findIndex((x) => x.id === id);
			if (index < 0) throw new StoreError(`${label} id=${id} 不存在`);
			list[index] = { id, ...value, updatedAt: new Date().toISOString() };
			return { id, action: 'update' };
		}
		const next = { id: nextIdIn(list, kind, profile.meta), ...value, updatedAt: new Date().toISOString() };
		list.push(next);
		return { id: next.id, action: 'add' };
	});
}

// 取 profile 上的目标列表（避免每个调用点重复样板）
function careerList(profile) { return profile.career; }
function relationList(profile) { return profile.relations; }
function reflectionList(profile) { return profile.reflections; }
function matterList(profile) { return profile.matters; }
function accountList(profile) { return profile.assets.accounts; }
function holdingList(profile) { return profile.assets.holdings; }

function removeFrom(listFn, id, label) {
	return mutate((profile) => {
		if (!validId(id)) throw new StoreError(`${label} id 非法`);
		const list = listFn(profile);
		const index = list.findIndex((x) => x.id === id);
		if (index < 0) throw new StoreError(`${label} id=${id} 不存在`);
		list.splice(index, 1);
		return { id, action: 'delete' };
	});
}

// 显式 entry schema：字段规则放进参数本身（模型可见的结构化契约），
// 描述只讲"做什么/何时用"，字段说明留在各自的 description 里——每个事实只说一次。
const SALARY_SCHEMA = {
	type: 'object',
	description: '薪资',
	properties: {
		amount: { type: 'number', description: '金额' },
		currency: { type: 'string', description: '币种，默认 CNY' },
		period: { type: 'string', enum: ['monthly', 'annual', 'hourly', 'total', 'other'], description: '计薪周期，默认 monthly' },
		notes: { type: 'string', description: '备注（年终奖、构成等）' },
	},
	additionalProperties: false,
};

const CAREER_ENTRY_SCHEMA = {
	type: 'object',
	description: '完整工作经历条目（add/update 必填；update 整体替换，未填字段清空）',
	properties: {
		company: { type: 'string', description: '公司名（必填）' },
		title: { type: 'string', description: '职位（必填）' },
		startDate: { type: 'string', description: '开始时间（必填）：YYYY / YYYY-MM / YYYY-MM-DD' },
		endDate: { type: 'string', description: '结束时间，格式同 startDate；留空表示在职' },
		location: { type: 'string', description: '工作地点' },
		content: { type: 'string', description: '工作内容（markdown）' },
		salary: SALARY_SCHEMA,
	},
	required: ['company', 'title', 'startDate'],
	additionalProperties: false,
};

const RELATION_ENTRY_SCHEMA = {
	type: 'object',
	description: '完整人际关系条目（add/update 必填）',
	properties: {
		name: { type: 'string', description: '姓名（必填）' },
		relation: { type: 'string', description: '与用户的关系（必填），如 母亲/大学室友/前同事/导师' },
		group: { type: 'string', description: '分组：家人/朋友/同事/同学/其他，默认 其他' },
		contact: { type: 'string', description: '联系方式' },
		notes: { type: 'string', description: '备注（长文本）' },
		tags: { type: 'array', items: { type: 'string' }, description: '标签' },
	},
	required: ['name', 'relation'],
	additionalProperties: false,
};

const REFLECTION_ENTRY_SCHEMA = {
	type: 'object',
	description: '完整感悟条目（add/update 必填）',
	properties: {
		date: { type: 'string', description: '记录日期（必填）YYYY-MM-DD' },
		title: { type: 'string', description: '标题' },
		content: { type: 'string', description: '正文（必填，markdown）' },
		tags: { type: 'array', items: { type: 'string' }, description: '标签' },
	},
	required: ['date', 'content'],
	additionalProperties: false,
};

const MATTER_STAGE_SCHEMA = {
	type: 'object',
	description: '阶段节点',
	properties: {
		date: { type: 'string', description: '日期 YYYY-MM-DD（可空 = 无确定日期的节点）' },
		label: { type: 'string', description: '节点内容（必填），如 还银行 A 100,000 / HR 四必问' },
		done: { type: 'boolean', description: '是否已达成，默认 false' },
	},
	required: ['label'],
	additionalProperties: false,
};

const MATTER_ENTRY_SCHEMA = {
	type: 'object',
	description: '完整人生事项条目（add/update 必填；update 整体替换，未填字段清空）',
	properties: {
		title: { type: 'string', description: '事项名（必填），如 X 公司 offer / 贷款清偿' },
		content: { type: 'string', description: '事件内容（markdown）' },
		subjects: { type: 'array', items: { type: 'string' }, description: '涉及主体：人/公司/机构' },
		start: { type: 'string', description: '开始节点 YYYY-MM-DD（可空）' },
		end: { type: 'string', description: '结束节点 YYYY-MM-DD（可空；事项完成时填）' },
		status: { type: 'string', enum: ['open', 'done', 'dropped'], description: '是否结束：open 进行中 / done 已完成 / dropped 已放弃，默认 open' },
		stages: { type: 'array', items: MATTER_STAGE_SCHEMA, description: '阶段节点列表（stage 动作可单独打勾）' },
		notes: { type: 'string', description: '备注' },
		tags: { type: 'array', items: { type: 'string' }, description: '标签' },
	},
	required: ['title'],
	additionalProperties: false,
};

const ACCOUNT_SCHEMA = {
	type: 'object',
	description: '账户条目（save-account 必填）',
	properties: {
		kind: { type: 'string', enum: ['bank', 'pay', 'stock'], description: 'bank 银行卡 / pay 支付宝微信等 / stock 股票账户（必填）' },
		name: { type: 'string', description: '名称（必填），如 银行 A·欠款' },
		balance: { type: 'number', description: '余额（必填）；欠款/负债记负数' },
		mask: { type: 'string', description: '卡号尾号等标识' },
		currency: { type: 'string', description: '币种，默认 CNY' },
		notes: { type: 'string', description: '备注（如还款计划）' },
	},
	required: ['kind', 'name', 'balance'],
	additionalProperties: false,
};

const HOLDING_SCHEMA = {
	type: 'object',
	description: '持仓条目（save-holding 必填）',
	properties: {
		account: { type: 'string', description: '归属账户（必填）：账户 id 或名称' },
		code: { type: 'string', description: '证券代码（必填）：600519 / 00700 / AAPL' },
		shares: { type: 'number', description: '股数（必填，正数）' },
		name: { type: 'string', description: '名称；留空可由行情回填' },
		market: { type: 'string', description: '市场：SH/SZ/BJ/HK/US 或 沪/深/北/港/美；留空按代码推断' },
		costPrice: { type: 'number', description: '成本价' },
		price: { type: 'number', description: '最新价（可交给 refresh-prices 维护）' },
		openDate: { type: 'string', description: '建仓日 YYYY-MM-DD；bench 盈利对比的区间起点，建议录入' },
		notes: { type: 'string', description: '备注' },
	},
	required: ['account', 'code', 'shares'],
	additionalProperties: false,
};

function idField(label) {
	return { type: 'string', description: `${label} id（get 读取这条全文，get/update/delete 必填，add 留空）` };
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

export function buildTools() {
	return [
		{
			name: 'personal_identity',
			description:
				'读取或更新用户基本信息（姓名/生日/城市/联系方式等；get 按出生日期自动算年龄）。' +
				'用户聊到自己基本情况时查询或记录。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['get', 'patch'], description: 'get 读取；patch 部分更新（只传要改的字段，未传字段不变）' },
					patch: {
						type: 'object',
						description: '要更新的身份字段（patch 必填，各字段均可选）',
						properties: {
							name: { type: 'string', description: '姓名' },
							gender: { type: 'string', description: '性别' },
							birthDate: { type: 'string', description: '出生日期 YYYY-MM-DD' },
							birthplace: { type: 'string', description: '出生地' },
							origin: { type: 'string', description: '归属地' },
							residence: { type: 'string', description: '现居地' },
							phone: { type: 'string', description: '电话' },
							email: { type: 'string', description: '邮箱' },
							notes: { type: 'string', description: '备注（长文本：证件、学历、健康等）' },
						},
						additionalProperties: false,
					},
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderIdentity(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return profileView(loadProfile());
				if (action === 'patch') {
					const patch = identityPatch(args.patch ?? {});
					if (Object.keys(patch).length === 0) throw new StoreError('patch 里没有可识别的字段');
					mutate((profile) => {
						Object.assign(profile.identity, patch);
					});
					return profileView(loadProfile());
				}
				throw new StoreError('action 需是 get 或 patch');
			},
		},
		{
			name: 'personal_career',
			description:
				'管理工作经历（list 按开始时间倒序并标记在职；update 按 id 整体替换）。' +
				'用户提到入职、离职、跳槽、薪资变化时更新。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['list', 'get', 'add', 'update', 'delete'], description: '操作类型' },
					id: idField('工作经历'),
					entry: CAREER_ENTRY_SCHEMA,
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderCareer(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return readOne('career', str(args, 'id'));
				if (action === 'list') return profileView(loadProfile());
				if (action === 'update' && (typeof args.id !== 'string' || args.id.trim() === '')) {
					throw new StoreError('update 需要提供 id（先 list 查询）');
				}
				if (action === 'add' || action === 'update') {
					const value = careerEntry(args.entry);
					const { result } = upsertInto(careerList, 'career', value, action === 'update' ? str(args, 'id') : '', '工作经历');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete') {
					const { result } = removeFrom(careerList, str(args, 'id'), '工作经历');
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 list / get / add / update / delete');
			},
		},
		{
			name: 'personal_relations',
			description:
				'管理「周围的人」（家人/朋友/同事/同学）：list / get / add / update / delete。' +
				'用户提到身边具体的人时记录，便于回忆人物关系。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['list', 'get', 'add', 'update', 'delete'], description: '操作类型' },
					id: idField('人际关系'),
					entry: RELATION_ENTRY_SCHEMA,
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderRelations(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return readOne('relations', str(args, 'id'));
				if (action === 'list') return profileView(loadProfile());
				if (action === 'update' && (typeof args.id !== 'string' || args.id.trim() === '')) {
					throw new StoreError('update 需要提供 id（先 list 查询）');
				}
				if (action === 'add' || action === 'update') {
					const value = relationEntry(args.entry);
					const { result } = upsertInto(relationList, 'relation', value, action === 'update' ? str(args, 'id') : '', '人际关系');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete') {
					const { result } = removeFrom(relationList, str(args, 'id'), '人际关系');
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 list / get / add / update / delete');
			},
		},
		{
			name: 'personal_reflections',
			description:
				'管理人生感悟（list 按日期倒序归档）。' +
				'用户表达感悟、复盘、阶段总结时，按当天日期记录。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['list', 'get', 'add', 'update', 'delete'], description: '操作类型' },
					id: idField('人生感悟'),
					entry: REFLECTION_ENTRY_SCHEMA,
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderReflections(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return readOne('reflections', str(args, 'id'));
				if (action === 'list') return profileView(loadProfile());
				if (action === 'update' && (typeof args.id !== 'string' || args.id.trim() === '')) {
					throw new StoreError('update 需要提供 id（先 list 查询）');
				}
				if (action === 'add' || action === 'update') {
					const value = reflectionEntry(args.entry);
					const { result } = upsertInto(reflectionList, 'reflection', value, action === 'update' ? str(args, 'id') : '', '人生感悟');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete') {
					const { result } = removeFrom(reflectionList, str(args, 'id'), '人生感悟');
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 list / get / add / update / delete');
			},
		},
		{
			name: 'personal_matters',
			description:
				'管理人生事项（有始有终、跨周跨月的事，如 offer/还款/搬家/手术）：含起止节点、可打勾的阶段节点、状态与涉及主体。' +
				'list 进行中在前；get 按 id 读全文；add/update/delete 增删改；stage 按 label 给阶段节点打勾/取消。' +
				'用户提到某件事的进展或告一段落时更新。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['list', 'get', 'add', 'update', 'delete', 'stage'], description: '操作类型' },
					id: idField('人生事项'),
					entry: MATTER_ENTRY_SCHEMA,
					stage: { type: 'string', description: 'stage 动作必填：阶段节点 label 的子串（取第一个命中）' },
					done: { type: 'boolean', description: 'stage 动作：该节点是否达成，默认 true' },
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderMatters(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return readOne('matters', str(args, 'id'));
				if (action === 'list') return profileView(loadProfile());
				if (action === 'stage') {
					const stageLabel = str(args, 'stage');
					if (stageLabel === '') throw new StoreError('stage 动作需要提供 stage（节点 label 子串）');
					const done = args.done !== false;
					const { result } = mutate((profile) => {
						const id = str(args, 'id');
						if (!validId(id)) throw new StoreError('人生事项 id 非法');
						const entry = profile.matters.find((x) => x.id === id);
						if (entry === undefined) throw new StoreError(`人生事项 id=${id} 不存在`);
						const stages = Array.isArray(entry.stages) ? entry.stages : [];
						const index = stages.findIndex((s) => String(s.label ?? '').includes(stageLabel));
						if (index < 0) throw new StoreError(`阶段节点没找到（子串"${stageLabel}"）`);
						stages[index] = { ...stages[index], done };
						entry.stages = stages;
						entry.updatedAt = new Date().toISOString();
						return { id, stage: stages[index].label, done };
					});
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'update' && (typeof args.id !== 'string' || args.id.trim() === '')) {
					throw new StoreError('update 需要提供 id（先 list 查询）');
				}
				if (action === 'add' || action === 'update') {
					const value = matterEntry(args.entry);
					const { result } = upsertInto(matterList, 'matter', value, action === 'update' ? str(args, 'id') : '', '人生事项');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete') {
					const { result } = removeFrom(matterList, str(args, 'id'), '人生事项');
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 list / get / add / update / delete / stage');
			},
		},
		{
			name: 'personal_assets',
			description:
				'管理个人资产台账：账户余额 + 股票持仓，按币种合计，欠款记负余额账户。' +
				'get 查看全部；save-*/delete-* 按 id 增改删账户与持仓；' +
				'refresh-prices 刷新全部持仓现价（腾讯免费行情，只发送证券代码）；bench 把每只持仓自建仓日起与沪深300、同行业对照股比较。' +
				'用户报余额或持仓变动时更新。',
			parameters: {
				type: 'object',
				properties: {
					action: {
						type: 'string',
						enum: ['get', 'refresh-prices', 'bench', 'save-account', 'delete-account', 'save-holding', 'delete-holding'],
						description: '操作类型',
					},
					id: { type: 'string', description: 'save-*/delete-* 时目标条目 id（save 留空表示新增）' },
					account: ACCOUNT_SCHEMA,
					holding: HOLDING_SCHEMA,
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(v && v.action === 'refresh-prices' ? renderRefresh(v) : (v && v.action === 'bench' ? renderBench(v) : renderAssets(unwrapView(v)))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get') return profileView(loadProfile());
				if (action === 'refresh-prices') return refreshPrices();
				if (action === 'bench') return buildBench(loadProfile().assets.holdings);
				if (action === 'save-account') {
					const value = accountEntry(args.account);
					const { result } = upsertInto(accountList, 'account', value, str(args, 'id'), '资产账户');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete-account') {
					const { result } = removeFrom(accountList, str(args, 'id'), '资产账户');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'save-holding') {
					const value = holdingEntry(args.holding);
					const { result } = upsertInto(holdingList, 'holding', value, str(args, 'id'), '持仓');
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete-holding') {
					const { result } = removeFrom(holdingList, str(args, 'id'), '持仓');
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 get / refresh-prices / bench / save-account / delete-account / save-holding / delete-holding');
			},
		},
		{
			name: 'personal_profile',
			description:
				'管理「画像」——agent 对用户的长期理解与协作偏好（性格/情绪/行为/认知/处境等维度各一节，更新记入 history）。' +
				'get 提供 id 只读该节，否则查看全部；upsert-section 按标题新增或整体替换一节；delete-section 按 id 删除；add-history 追加记录。' +
				'形成新的稳定认知、用户问「你怎么看我」或要求修正画像时调用。',
			parameters: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['get', 'upsert-section', 'delete-section', 'add-history'], description: '操作类型' },
					id: { type: 'string', description: 'get 可选、delete-section 必填。画像维度 id' },
					title: { type: 'string', description: 'upsert-section 必填：维度标题，如 性格/情绪模式/行为模式/认知特点/当前处境/红线；同标题的维度整体更新' },
					content: { type: 'string', description: 'upsert-section 必填：维度正文（markdown，整体替换该维度内容）' },
					date: { type: 'string', description: 'add-history 必填：记录日期 YYYY-MM-DD' },
					note: { type: 'string', description: 'add-history 必填：这次画像更新了什么' },
				},
				required: ['action'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderProfile(unwrapView(v))) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				const action = str(args, 'action');
				if (action === 'get' && Object.hasOwn(args, 'id')) return readOne('profile', str(args, 'id'));
				if (action === 'get') return profileView(loadProfile());
				if (action === 'upsert-section') {
					const value = profileSectionEntry({ title: args.title, content: args.content });
					const { result } = mutate((profile) => {
						const sections = profile.profile.sections;
						const index = sections.findIndex((x) => x.title === value.title);
						if (index >= 0) {
							sections[index] = { id: sections[index].id, ...value, updatedAt: new Date().toISOString() };
							return { id: sections[index].id, action: 'update' };
						}
						const next = { id: nextIdIn(sections, 'profileSection', profile.meta), ...value, updatedAt: new Date().toISOString() };
						sections.push(next);
						return { id: next.id, action: 'add' };
					});
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'delete-section') {
					const id = str(args, 'id');
					const { result } = mutate((profile) => {
						if (!validId(id)) throw new StoreError('画像维度 id 非法');
						const sections = profile.profile.sections;
						const index = sections.findIndex((x) => x.id === id);
						if (index < 0) throw new StoreError(`画像维度 id=${id} 不存在`);
						sections.splice(index, 1);
						return { id, action: 'delete' };
					});
					return { ...result, profile: profileView(loadProfile()) };
				}
				if (action === 'add-history') {
					const value = profileHistoryEntry({ date: args.date, note: args.note });
					const { result } = mutate((profile) => {
						profile.profile.history.push({ ...value });
						return { action: 'add-history', date: value.date };
					});
					return { ...result, profile: profileView(loadProfile()) };
				}
				throw new StoreError('action 需是 get / upsert-section / delete-section / add-history');
			},
		},
		{
			name: 'personal_context',
			description:
				'一次拿全用户个人上下文摘要：身份、当前在职、身边的人、最新感悟、资产合计与主要持仓。' +
				'包含进行中事项和下一阶段。仅需局部资料时优先 personal_search 限类别查询。',
			parameters: { type: 'object', properties: {}, additionalProperties: false },
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderContext(v)) },
			async execute() {
				return contextDigest(loadProfile());
			},
		},
		{
			name: 'personal_search',
			description:
				'跨个人档案模糊搜索：一个关键词同时查基本信息/工作经历/周围的人/人生感悟/人生事项/资产账户/持仓，返回命中 id、字段与摘要。' +
				'生活规划查 matters，工作查 career，创作查 reflections 或显式指定 profile 查偏好。按命中 id 调对应 get 读原文。',
			parameters: {
				type: 'object',
				properties: {
					query: { type: 'string', description: '关键词（大小写不敏感包含匹配），如 "张某"、"某公司"、"600519"、"炒股"；多个关键词空格分隔、需全部命中' },
					categories: {
						type: 'array',
						items: { type: 'string', enum: Object.keys(CATEGORY_LABELS) },
						description: '限查类别。画像 profile 仅显式指定时参与，缺省查其余类别。',
					},
				},
				required: ['query'],
				additionalProperties: false,
			},
			output: { schema: OBJ_SCHEMA, render: (_a, v) => block(renderSearch(v)) },
			async execute(rawArgs) {
				const args = rawArgs || {};
				return searchProfile(loadProfile(), str(args, 'query'), Array.isArray(args.categories) ? args.categories : null);
			},
		},
	];
}
