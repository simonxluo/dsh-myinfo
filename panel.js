/**
 * dsh-myinfo — 设置页面板 API（Host webServer 路由）。
 *
 * GET  返回完整档案视图（profileView：含派生的年龄、在职标记、资产合计）。
 * GET /_dsh/dsh-myinfo/profile 只读返回画像（sections + history），同口径 localhost 校验。
 * POST {action, ...} 与 agent 工具共用 store 校验：
 *   identity-patch / career-save / career-delete / relation-save /
 *   relation-delete / reflection-save / reflection-delete /
 *   matter-save / matter-delete / matter-stage /
 *   account-save / account-delete / holding-save / holding-delete
 *
 * 访问控制沿用 dsh-ssh-manager 的面板语义：仅本机回环、Host 必须是
 * localhost 名（防 DNS rebinding）、POST 必须是 JSON 且 Origin/Sec-Fetch-Site
 * 合法（防跨站写入）。
 */
import {
	StoreError, accountEntry, careerEntry, holdingEntry, identityPatch,
	loadProfile, mutate, profileView, reflectionEntry, relationEntry, validId,
	matterEntry, attachmentEntry, dataFile,
} from './store.js';
import { nextIdIn } from './ids.js';
import { buildBench } from './bench.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const PANEL_ROUTE = '/_dsh/dsh-myinfo/panel';
export const QUOTES_ROUTE = '/_dsh/dsh-myinfo/quotes';
export const BENCH_ROUTE = '/_dsh/dsh-myinfo/bench';
export const ATTACH_ROUTE = '/_dsh/dsh-myinfo/attachment';
export const PROFILE_ROUTE = '/_dsh/dsh-myinfo/profile';

/** bench 结果缓存（日K数据一天一变，600 秒足够；面板打开时拉一次）。 */
let benchCache = { at: 0, inflight: null, value: null };

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function firstLine(text) {
	const line = String(text ?? '').split('\n', 1)[0].trim();
	return line.length > 160 ? line.slice(0, 160) + '…' : line;
}

/** Host 头判定：undefined 放行，否则是拒绝原因（防 rebinding 域名读面板）。 */
function hostVerdict(host) {
	if (typeof host !== 'string' || host.trim() === '') return undefined;
	const text = host.trim().toLowerCase();
	const name = text.startsWith('[') ? text.slice(0, text.indexOf(']') + 1) : text.split(':')[0];
	return LOCAL_HOSTNAMES.has(name) ? undefined : `host "${host}" is not a localhost name`;
}

/** 跨站写入门判定：undefined 放行，否则 {status, message}。 */
function postVerdict(headers) {
	const contentType = String(headers['content-type'] ?? '');
	if (!contentType.toLowerCase().includes('application/json')) {
		return { status: 415, message: 'dsh-myinfo panel accepts application/json only' };
	}
	const origin = headers.origin;
	if (typeof origin === 'string' && origin.trim() !== '') {
		let url;
		try { url = new URL(origin); } catch { url = undefined; }
		if (url !== undefined && (url.protocol === 'http:' || url.protocol === 'https:')
			&& !LOCAL_HOSTNAMES.has(url.hostname.toLowerCase())) {
			return { status: 403, message: `origin "${origin}" is not allowed to write dsh-myinfo data` };
		}
	}
	const site = headers['sec-fetch-site'];
	if (typeof site === 'string' && site !== '' && site !== 'same-origin' && site !== 'none') {
		return { status: 403, message: `a ${site} request may not write dsh-myinfo data` };
	}
	return undefined;
}

function sendPanelJson(response, status, value) {
	const payload = JSON.stringify(value);
	response.writeHead(status, {
		'content-type': 'application/json',
		'cache-control': 'no-store',
		'content-length': Buffer.byteLength(payload),
	});
	response.end(payload);
}

function readJsonBody(request, response) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		const fail = (kind, message) => {
			const error = new Error(message);
			error.kind = kind;
			return error;
		};
		request.on('data', (chunk) => {
			size += chunk.length;
			if (size > 256 * 1024) {
				if (!response.writableEnded && !response.destroyed) {
					sendPanelJson(response, 413, { ok: false, error: { code: 'too-large', message: 'request body exceeds 256 KiB' } });
					// 等响应真正发完再断开请求，避免 413 响应体被截断。
					response.once('finish', () => request.destroy());
					response.once('close', () => request.destroy());
				} else {
					request.destroy();
				}
				reject(fail('too-large', 'body too large'));
				return;
			}
			chunks.push(chunk);
		});
		request.on('end', () => {
			try {
				resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8')));
			} catch (error) {
				reject(fail('bad-json', `invalid JSON body: ${firstLine(error.message)}`));
			}
		});
		request.on('error', reject);
	});
}

// ---------------------------------------------------------------------------
// POST 动作
// ---------------------------------------------------------------------------

function upsert(listFn, kind, value, id, label) {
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

function remove(listFn, id, label) {
	return mutate((profile) => {
		if (!validId(id)) throw new StoreError(`${label} id 非法`);
		const list = listFn(profile);
		const index = list.findIndex((x) => x.id === id);
		if (index < 0) throw new StoreError(`${label} id=${id} 不存在`);
		list.splice(index, 1);
		return { id, action: 'delete' };
	});
}

// ---------------------------------------------------------------------------
// 附件（图片）：文件存 dataFile 同目录 attachments/，档案只记元数据。
// ---------------------------------------------------------------------------

const ATTACH_EXTS = {
	'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp',
	'image/gif': '.gif', 'image/heic': '.heic', 'image/heif': '.heif',
};
const ATTACH_MAX_BYTES = 8 * 1024 * 1024;

function attachmentsDir(fileName) {
	const dir = join(dirname(dataFile()), 'attachments');
	return fileName === undefined ? dir : join(dir, fileName);
}

/** 附件写入门判定（同 postVerdict 的跨站检查，但不限定 JSON）。 */
function attachPostVerdict(headers) {
	const origin = headers.origin;
	if (typeof origin === 'string' && origin.trim() !== '') {
		let url;
		try { url = new URL(origin); } catch { url = undefined; }
		if (url !== undefined && (url.protocol === 'http:' || url.protocol === 'https:')
			&& !LOCAL_HOSTNAMES.has(url.hostname.toLowerCase())) {
			return { status: 403, message: `origin "${origin}" is not allowed to write dsh-myinfo data` };
		}
	}
	const site = headers['sec-fetch-site'];
	if (typeof site === 'string' && site !== '' && site !== 'same-origin' && site !== 'none') {
		return { status: 403, message: `a ${site} request may not write dsh-myinfo data` };
	}
	return undefined;
}

/** ATTACH_ROUTE：POST 上传图片（raw body），GET ?id= 取回文件（immutable 缓存）。 */
async function handleAttachment(request, response) {
	const remote = String(request.socket?.remoteAddress ?? '');
	if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
		sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'dsh-myinfo attachments are localhost-only' } });
		return;
	}
	const host = hostVerdict(request.headers.host);
	if (host !== undefined) {
		sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: host } });
		return;
	}
	if (request.method === 'GET') {
		let id = '';
		try { id = new URL(request.url, 'http://localhost').searchParams.get('id') ?? ''; } catch { id = ''; }
		if (!validId(id)) { sendPanelJson(response, 404, { ok: false, error: { code: 'not-found', message: 'unknown attachment id' } }); return; }
		const entry = loadProfile().attachments.find((x) => x.id === id);
		if (entry === undefined) { sendPanelJson(response, 404, { ok: false, error: { code: 'not-found', message: 'unknown attachment id' } }); return; }
		let bytes;
		try { bytes = await readFile(attachmentsDir(entry.file)); }
		catch { sendPanelJson(response, 404, { ok: false, error: { code: 'not-found', message: 'attachment file missing on disk' } }); return; }
		response.writeHead(200, {
			'content-type': entry.mime,
			'content-length': bytes.length,
			'cache-control': 'private, max-age=31536000, immutable',
			'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
		});
		response.end(bytes);
		return;
	}
	if (request.method !== 'POST') {
		response.writeHead(405, { 'allow': 'GET, POST' });
		response.end();
		return;
	}
	const verdict = attachPostVerdict(request.headers);
	if (verdict !== undefined) {
		sendPanelJson(response, verdict.status, { ok: false, error: { code: 'untrusted', message: verdict.message } });
		return;
	}
	const mime = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
	const ext = ATTACH_EXTS[mime];
	if (ext === undefined) {
		sendPanelJson(response, 415, { ok: false, error: { code: 'bad-mime', message: `unsupported content-type "${mime}" (png/jpg/webp/gif/heic)` } });
		return;
	}
	const headerText = (key, fallback) => {
		try { return decodeURIComponent(String(request.headers[key] ?? fallback)); } catch { return fallback; }
	};
	const name = headerText('x-dmi-name', 'image' + ext).slice(0, 200);
	const note = headerText('x-dmi-note', '').slice(0, 500);
	const chunks = [];
	let size = 0;
	for await (const chunk of request) {
		size += chunk.length;
		if (size > ATTACH_MAX_BYTES) {
			sendPanelJson(response, 413, { ok: false, error: { code: 'too-large', message: 'attachment exceeds 8 MiB' } });
			request.destroy();
			return;
		}
		chunks.push(chunk);
	}
	if (size === 0) {
		sendPanelJson(response, 400, { ok: false, error: { code: 'empty', message: 'empty attachment body' } });
		return;
	}
	const bytes = Buffer.concat(chunks);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	let created;
	try {
		created = mutate((profile) => {
			const id = nextIdIn(profile.attachments, 'attachment', profile.meta);
			const file = id + ext;
			const value = attachmentEntry({ name, mime, size: bytes.length, file, sha256, note });
			const now = new Date().toISOString();
			profile.attachments.push({ id, ...value, createdAt: now, updatedAt: now });
			return { id, file };
		}).result;
	} catch (error) {
		const status = error instanceof StoreError ? 400 : 500;
		sendPanelJson(response, status, { ok: false, error: { code: 'error', message: firstLine(error?.message ?? String(error)) } });
		return;
	}
	try {
		await mkdir(attachmentsDir(), { recursive: true });
		await writeFile(attachmentsDir(created.file), bytes);
	} catch (error) {
		// 文件写失败则回滚元数据，避免「有记录无文件」的悬空条目。
		mutate((profile) => {
			const index = profile.attachments.findIndex((x) => x.id === created.id);
			if (index >= 0) profile.attachments.splice(index, 1);
			return { id: created.id, rolledBack: true };
		});
		sendPanelJson(response, 500, { ok: false, error: { code: 'write-failed', message: firstLine(error?.message ?? String(error)) } });
		return;
	}
	sendPanelJson(response, 200, { ok: true, value: created });
}

/** POST 动作表：成功返回 {status, value}，未知动作返回 {status, error}。 */
function applyAction(body) {
	const action = String(body?.action ?? '');
	const id = String(body?.id ?? '').trim();
	const done = (result) => ({ status: 200, value: result });
	switch (action) {
		case 'identity-patch': {
			const patch = identityPatch(body?.patch ?? {});
			if (Object.keys(patch).length === 0) throw new StoreError('patch 里没有可识别的字段');
			mutate((profile) => { Object.assign(profile.identity, patch); });
			return done({ updated: true, fields: Object.keys(patch) });
		}
		case 'career-save':
			return done(upsert((p) => p.career, 'career', careerEntry(body?.entry), id, '工作经历').result);
		case 'career-delete':
			return done(remove((p) => p.career, id, '工作经历').result);
		case 'relation-save':
			return done(upsert((p) => p.relations, 'relation', relationEntry(body?.entry), id, '人际关系').result);
		case 'relation-delete':
			return done(remove((p) => p.relations, id, '人际关系').result);
		case 'reflection-save':
			return done(upsert((p) => p.reflections, 'reflection', reflectionEntry(body?.entry), id, '人生感悟').result);
		case 'reflection-delete':
			return done(remove((p) => p.reflections, id, '人生感悟').result);
		case 'matter-save':
			return done(upsert((p) => p.matters, 'matter', matterEntry(body?.entry), id, '人生事项').result);
		case 'matter-delete':
			return done(remove((p) => p.matters, id, '人生事项').result);
		case 'matter-stage': {
			const stageLabel = String(body?.stage ?? '').trim();
			if (stageLabel === '') throw new StoreError('matter-stage 需要提供 stage（节点 label 子串）');
			const stageDone = body?.done !== false;
			return done(mutate((profile) => {
				if (!validId(id)) throw new StoreError('人生事项 id 非法');
				const entry = profile.matters.find((x) => x.id === id);
				if (entry === undefined) throw new StoreError(`人生事项 id=${id} 不存在`);
				const stages = Array.isArray(entry.stages) ? entry.stages : [];
				const index = stages.findIndex((s) => String(s.label ?? '').includes(stageLabel));
				if (index < 0) throw new StoreError(`阶段节点没找到（子串"${stageLabel}"）`);
				stages[index] = { ...stages[index], done: stageDone };
				entry.stages = stages;
				entry.updatedAt = new Date().toISOString();
				return { id, stage: stages[index].label, done: stageDone };
			}).result);
		}
		case 'account-save':
			return done(upsert((p) => p.assets.accounts, 'account', accountEntry(body?.entry), id, '资产账户').result);
		case 'account-delete':
			return done(remove((p) => p.assets.accounts, id, '资产账户').result);
		case 'holding-save':
			return done(upsert((p) => p.assets.holdings, 'holding', holdingEntry(body?.entry), id, '持仓').result);
		case 'holding-delete':
			return done(remove((p) => p.assets.holdings, id, '持仓').result);
		case 'attachment-delete': {
			const outcome = mutate((profile) => {
				if (!validId(id)) throw new StoreError('附件 id 非法');
				const list = profile.attachments;
				const index = list.findIndex((x) => x.id === id);
				if (index < 0) throw new StoreError(`附件 id=${id} 不存在`);
				const entry = list[index];
				list.splice(index, 1);
				unlink(attachmentsDir(entry.file)).catch(() => {}); // 文件删除 best-effort，元数据为准
				return { id, action: 'delete' };
			});
			return done(outcome.result);
		}
		default:
			return { status: 400, error: { code: 'bad-action', message: `unknown action "${action}"` } };
	}
}

/** 挂载面板路由；由 index.js 在 webServer 可用时调用。poller 非空时加挂实时行情只读路由。 */
export function installPanelWeb(ctx, poller) {
	ctx.inject(['webServer'], (webCtx) => {
		webCtx.effect(() => webCtx.webServer.register({
			kind: 'exact',
			path: ATTACH_ROUTE,
			handler: (request, response) => handleAttachment(request, response).catch((error) => {
				if (!response.headersSent) {
					sendPanelJson(response, 500, { ok: false, error: { code: 'error', message: firstLine(error?.message ?? String(error)) } });
				} else { response.end(); }
			}),
		}));
		if (poller !== null && poller !== undefined) {
			webCtx.effect(() => webCtx.webServer.register({
				kind: 'exact',
				path: BENCH_ROUTE,
				handler: async (request, response) => {
					const remote = String(request.socket?.remoteAddress ?? '');
					if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'dsh-myinfo bench is localhost-only' } });
						return;
					}
					// Host 头也必须是 localhost 名：防 DNS rebinding 域名读对比数据（与 panel/quotes 同口径）。
					const host = hostVerdict(request.headers.host);
					if (host !== undefined) {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: host } });
						return;
					}
					if (request.method !== 'GET') {
						response.writeHead(405, { allow: 'GET' });
						response.end();
						return;
					}
					// URL 带 ?fresh=1 时绕过缓存（刚改完 openDate 想立刻看对比）。
					const url = new URL(request.url ?? BENCH_ROUTE, 'http://localhost');
					const fresh = url.searchParams.get('fresh') === '1';
					if (!fresh && benchCache.value !== null && Date.now() - benchCache.at < 600_000) {
						sendPanelJson(response, 200, { ok: true, value: benchCache.value });
						return;
					}
					try {
						if (benchCache.inflight === null) {
							benchCache.inflight = buildBench(loadProfile().assets.holdings)
								.finally(() => { benchCache.at = Date.now(); benchCache.inflight = null; })
								.then((value) => { benchCache.value = value; return value; });
						}
						sendPanelJson(response, 200, { ok: true, value: await benchCache.inflight });
					} catch (error) {
						sendPanelJson(response, 500, { ok: false, error: { code: 'error', message: firstLine(error?.message ?? String(error)) } });
					}
				},
			}));
			webCtx.effect(() => webCtx.webServer.register({
				kind: 'exact',
				path: QUOTES_ROUTE,
				handler: async (request, response) => {
					const remote = String(request.socket?.remoteAddress ?? '');
					if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'dsh-myinfo quotes is localhost-only' } });
						return;
					}
					const host = hostVerdict(request.headers.host);
					if (host !== undefined) {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: host } });
						return;
					}
					if (request.method !== 'GET') {
						response.writeHead(405, { allow: 'GET' });
						response.end();
						return;
					}
					sendPanelJson(response, 200, { ok: true, value: poller.snapshot() });
				},
			}));
		}
		// 画像只读路由（与 panel/quotes 同口径的 localhost + Host 校验），供客户端「画像」页签拉取。
		webCtx.effect(() => webCtx.webServer.register({
			kind: 'exact',
			path: PROFILE_ROUTE,
			handler: (request, response) => {
				const remote = String(request.socket?.remoteAddress ?? '');
				if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
					sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'dsh-myinfo profile is localhost-only' } });
					return;
				}
				const host = hostVerdict(request.headers.host);
				if (host !== undefined) {
					sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: host } });
					return;
				}
				if (request.method !== 'GET') {
					response.writeHead(405, { allow: 'GET' });
					response.end();
					return;
				}
				sendPanelJson(response, 200, { ok: true, value: profileView(loadProfile()).profile });
			},
		}));
		webCtx.effect(() => webCtx.webServer.register({
			kind: 'exact',
			path: PANEL_ROUTE,
			handler: async (request, response) => {
				try {
					const remote = String(request.socket?.remoteAddress ?? '');
					if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: 'dsh-myinfo panel is localhost-only' } });
						return;
					}
					const host = hostVerdict(request.headers.host);
					if (host !== undefined) {
						sendPanelJson(response, 403, { ok: false, error: { code: 'forbidden', message: host } });
						return;
					}
					if (request.method === 'GET') {
						sendPanelJson(response, 200, { ok: true, value: profileView(loadProfile()) });
						return;
					}
					if (request.method !== 'POST') {
						response.writeHead(405, { allow: 'GET, POST' });
						response.end();
						return;
					}
					const post = postVerdict(request.headers);
					if (post !== undefined) {
						sendPanelJson(response, post.status, { ok: false, error: { code: 'untrusted', message: post.message } });
						return;
					}
					const body = await readJsonBody(request, response);
					const outcome = applyAction(body);
					if (outcome.error !== undefined) {
						sendPanelJson(response, outcome.status, { ok: false, error: outcome.error });
					} else {
						sendPanelJson(response, outcome.status, { ok: true, value: outcome.value });
					}
				} catch (error) {
					// readJsonBody 的 kind 分流在前：畸形请求体是客户端问题（400），不是服务端 500，
					// 且不回传解析器细节；其余按业务错 400 / 内部错 500。
					let status = error instanceof StoreError ? 400 : 500;
					let code = 'error';
					let message = firstLine(error?.message ?? String(error));
					if (error?.kind === 'bad-json') {
						status = 400; code = 'bad-json'; message = 'invalid JSON body';
					} else if (error?.kind === 'too-large') {
						status = 413; code = 'too-large'; message = 'request body too large';
					}
					if (!response.headersSent) {
						sendPanelJson(response, status, { ok: false, error: { code, message } });
					} else {
						response.end();
					}
				}
			},
		}));
	});
}
