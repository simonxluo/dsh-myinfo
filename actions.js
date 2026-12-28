// Both the panel and agent tools write through these transactions.
import {
	StoreError, accountEntry, careerEntry, holdingEntry, identityPatch, matterEntry,
	mutate, reflectionEntry, relationEntry, validId,
} from './store.js';
import { nextId } from './ids.js';

const collections = {
	career: { list: (p) => p.career, prefix: 'c', parse: careerEntry, label: '工作经历' },
	relation: { list: (p) => p.relations, prefix: 'r', parse: relationEntry, label: '人际关系' },
	reflection: { list: (p) => p.reflections, prefix: 'f', parse: reflectionEntry, label: '人生感悟' },
	matter: { list: (p) => p.matters, prefix: 'm', parse: matterEntry, label: '人生事项' },
	account: { list: (p) => p.assets.accounts, prefix: 'a', parse: accountEntry, label: '资产账户' },
	holding: { list: (p) => p.assets.holdings, prefix: 'h', parse: holdingEntry, label: '持仓' },
};

function indexOf(list, id, label) {
	if (!validId(id)) throw new StoreError(`${label} id 非法`);
	const index = list.findIndex((entry) => entry.id === id);
	if (index < 0) throw new StoreError(`${label} id=${id} 不存在`);
	return index;
}

export function changeIdentity(input) {
	const patch = identityPatch(input);
	const fields = Object.keys(patch);
	if (!fields.length) throw new StoreError('patch 里没有可识别的字段');
	return mutate((profile) => {
		Object.assign(profile.identity, patch);
		return { updated: true, fields };
	});
}

export function saveEntry(kind, input, id = '') {
	const { list, prefix, parse, label } = collections[kind];
	const value = parse(input);
	return mutate((profile) => {
		const items = list(profile);
		const index = id ? indexOf(items, id, label) : items.length;
		const key = id || nextId(profile, prefix);
		items[index] = { id: key, ...value, updatedAt: new Date().toISOString() };
		return { id: key, action: id ? 'update' : 'add' };
	});
}

export function deleteEntry(kind, id) {
	const { list, label } = collections[kind];
	return mutate((profile) => {
		const items = list(profile);
		items.splice(indexOf(items, id, label), 1);
		return { id, action: 'delete' };
	});
}

export function changeStage(id, label, done) {
	if (!label) throw new StoreError('stage 动作需要提供 stage（节点 label 子串）');
	return mutate((profile) => {
		const matter = profile.matters[indexOf(profile.matters, id, '人生事项')];
		const stage = matter.stages.find((item) => item.label.includes(label));
		if (!stage) throw new StoreError(`阶段节点没找到（子串"${label}"）`);
		stage.done = done;
		matter.updatedAt = new Date().toISOString();
		return { id, stage: stage.label, done };
	});
}
