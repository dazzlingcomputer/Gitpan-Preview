/* ================= 全局状态 ================= */
var SPLITS = [1, 2, 3, 5, 10];
var S = { cfg: { title: 'Gitpan', name: 'Gitpan', logo: 0, thumbs: true, split: 3 }, dir: 'root', path: [], items: [], sel: new Set(), mode: 'dir', q: '', rows: {}, ready: false, share: null, sort: parseInt(ls('gp_sort') || '0', 10) || 0 };
var UI = {};
var MASKS = [];
