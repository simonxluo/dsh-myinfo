// A missing counter means this collection has never had a record.
// checkProfile verifies that persisted IDs never exceed the counter.
export function nextId(profile, prefix) {
	const seq = profile.meta.idSeq;
	const n = (seq[prefix] ?? 0) + 1;
	if (!Number.isSafeInteger(n)) throw new Error('档案编号超出范围');
	seq[prefix] = n;
	return prefix + n;
}
